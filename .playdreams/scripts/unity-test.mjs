#!/usr/bin/env node
// Run a Unity project's tests with the editor CLOSED, and say what the run proves.
//
//   node unity-test.mjs --project <unityProjectDir> --mode EditMode|PlayMode --results <file>
//        [--filter <names>] [--unity <Unity binary>] [--log <file>] [--timeout-ms N]
//
//   --filter   full names of classes or tests, separated by `;`, or a regular expression (Unity's
//              own -testFilter)
//   --unity    defaults to UNITY_EDITOR (.env or the environment)
//   --results  the results file (NUnit XML). It exists afterwards only when tests really ran.
//
// Zero tests, a compile error, a project open in another editor, a missing test package, a licence
// error, a time-out, or a file from an earlier run is never a pass.
// test-first.mjs reads this command as its Unity runner, and adds --results itself.
// Exit (verdict.mjs EXIT): 0 all tests passed, 1 a test failed or the project does not compile,
// 2 unverifiable (usage, or no evidence), 3 blocked (the project is open).
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { projectTempFile } from "./lib/project-tmp.mjs";
import { launchProblem, launchUnity, testArgs } from "./lib/unity-batch.mjs";
import { unityMismatchWarning } from "./lib/unity-mismatch.mjs";
import { parseUnityResults, UNITY_TEST_TIMEOUT_MS } from "./lib/unity-test-evidence.mjs";
import { repoRoot } from "./paths.mjs";
import { EXIT } from "./verdict.mjs";

export const TEST_PACKAGE = "com.unity.test-framework";
const TESTS_DONE = /Test run completed\. Exiting with code (\d+)/;
const MODES = ["EditMode", "PlayMode"];
const FLAGS = ["project", "mode", "filter", "results", "unity", "log", "timeout-ms"];
const USAGE =
  "usage: unity-test.mjs --project <dir> --mode EditMode|PlayMode --results <file> [--filter <names>] [--unity <Unity binary>] [--log <file>] [--timeout-ms N]";
const EXIT_FOR = {
  pass: EXIT.pass,
  fail: EXIT.fail,
  unverifiable: EXIT.unverifiable,
  blocked: EXIT.absent,
};

const noTests = (status, reason) => ({ status, reason, tests: false, cases: [] });

/**
 * The verdict over one launchUnity() result (lib/unity-batch.mjs):
 * { status: "pass"|"fail"|"unverifiable"|"blocked", reason, tests, cases }. `tests` is true only for a
 * complete run of at least one test whose exit code agrees with its results: only that is evidence.
 */
export function judgeTestRun(run, { timeoutMs = null } = {}) {
  const problem = launchProblem(run, { timeoutMs });
  if (problem) return noTests(problem.status, problem.reason);
  const done = TESTS_DONE.exec(run.log.text);
  if (!done) return noTests("unverifiable", "the log has no test-run completion line");
  if (run.xml?.status !== "ok")
    return noTests("unverifiable", `the results file is ${run.xml?.status ?? "missing"}`);
  const cases = parseUnityResults(run.xml.text);
  if (!cases) return noTests("unverifiable", "the results file is damaged or incomplete");
  if (!cases.length) return noTests("unverifiable", "no test ran: check --filter and --mode");
  const n = (s) => cases.filter((c) => c.status === s).length;
  const counts = `${n("pass")} passed, ${n("fail")} failed, ${n("skip")} skipped`;
  // Unity exits 0 when nothing failed and 2 when a test failed.
  const want = n("fail") ? 2 : 0;
  if (run.exitCode !== want || Number(done[1]) !== want)
    return noTests(
      "unverifiable",
      `Unity exited ${run.exitCode ?? "abnormally"}, which does not fit its results (${counts})`,
    );
  if (n("fail")) return { status: "fail", reason: counts, tests: true, cases };
  if (n("pass")) return { status: "pass", reason: counts, tests: true, cases };
  return { status: "unverifiable", reason: `no test passed: ${counts}`, tests: true, cases };
}

const readJson = (f) => {
  try {
    return JSON.parse(readFileSync(f, "utf8"));
  } catch {
    return null;
  }
};

/** Why this folder cannot run tests, or null. */
export function projectProblem(project) {
  if (!existsSync(path.join(project, "ProjectSettings", "ProjectVersion.txt")))
    return `${project} is not a Unity project (no ProjectSettings/ProjectVersion.txt)`;
  const manifest = readJson(path.join(project, "Packages", "manifest.json"));
  if (!manifest) return "Packages/manifest.json is missing or damaged";
  // Another package can bring it in; the lock file then lists it.
  const lock = readJson(path.join(project, "Packages", "packages-lock.json"));
  if (manifest.dependencies?.[TEST_PACKAGE] || lock?.dependencies?.[TEST_PACKAGE]) return null;
  return `the package ${TEST_PACKAGE} is not installed: add "Test Framework" in Unity's Package Manager`;
}

/** Launch and judge one run -> judgeTestRun's verdict. The results file stays only as evidence. */
export function runUnityTests({ project, mode, filter, results, logFile, unity, timeoutMs, deps }) {
  rmSync(results, { force: true }); // an old file must not outlive a run that is refused
  const problem = projectProblem(project);
  if (problem) return noTests("unverifiable", problem);
  for (const f of [results, logFile]) mkdirSync(path.dirname(f), { recursive: true });
  const run = launchUnity({
    unity,
    args: testArgs(project, mode, results, filter),
    logFile,
    results,
    lockPath: project,
    timeoutMs,
    deps,
  });
  const v = judgeTestRun(run, { timeoutMs });
  if (!v.tests) rmSync(results, { force: true });
  return v;
}

/** -> { options } or { error }. An unknown or empty flag is an error, so a typo never widens a run. */
export function parseArgs(argv, env = process.env) {
  const o = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i].replace(/^--/, "");
    if (!argv[i].startsWith("--") || !FLAGS.includes(name))
      return { error: `unknown argument: ${argv[i]}` };
    if (!argv[i + 1] || argv[i + 1].startsWith("--")) return { error: `--${name} needs a value` };
    o[name] = argv[i + 1];
  }
  for (const k of ["project", "mode", "results"]) if (!o[k]) return { error: `--${k} is required` };
  if (!MODES.includes(o.mode)) return { error: "--mode is EditMode or PlayMode" };
  const timeoutMs = Number(o["timeout-ms"] ?? UNITY_TEST_TIMEOUT_MS);
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0)
    return { error: "--timeout-ms is a number of milliseconds" };
  const unity = o.unity ?? env.UNITY_EDITOR;
  if (!unity) return { error: "no Unity editor: set UNITY_EDITOR, or pass --unity <Unity binary>" };
  const log = o.log ?? projectTempFile(`unity-test/test-${process.pid}-${Date.now()}.log`);
  return {
    options: {
      project: path.resolve(o.project),
      mode: o.mode,
      filter: o.filter ?? null,
      results: path.resolve(o.results),
      logFile: path.resolve(log),
      unity,
      timeoutMs,
    },
  };
}

function main(argv) {
  loadEnvOrExit(repoRoot(import.meta.url)); // UNITY_EDITOR may live in .env
  const { options, error } = parseArgs(argv);
  if (error) {
    console.error(`${USAGE}\n[unity-test] UNVERIFIABLE: ${error}`);
    process.exit(EXIT.unverifiable);
  }
  const warning = unityMismatchWarning(options);
  if (warning) console.error(`[unity-test] ${warning}`);
  const v = runUnityTests(options);
  for (const c of v.cases.filter((x) => x.status === "fail"))
    console.error(`  ${c.name} (${c.failure}): ${c.message.split(/\r?\n/, 3).join(" | ")}`);
  console.error(`[unity-test] log: ${options.logFile}`);
  console.error(`[unity-test] ${v.status.toUpperCase()}: ${options.mode}, ${v.reason}`);
  process.exit(EXIT_FOR[v.status]);
}

if (isEntrypoint(import.meta.url)) main(process.argv.slice(2));
