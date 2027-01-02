// run-smoke-cli — the CLI driver for run-smoke.mjs, split out for the 300-line cap. run-smoke.mjs's
// entry guard delegates here; the library (runSmoke, the verdict/parse helpers) stays there and is
// imported back. `main` parses argv, runs the boot smoke or the GUT suite, and records the verify
// artifact (bound to the source revision via stampFreshness's provenance path).
import "./lib/script-run.mjs";
import path from "node:path";
import { readFeatureId, stampFreshness, writeVerifyRecord } from "./feature-verify-record.mjs";
import { readConfig, resolveGameRoot } from "./game-dir.mjs";
import { loadEnvInto } from "./lib/env-layers.mjs";
import { createIsolatedUserDir, isolationOptIn } from "./lib/isolated-user-dir.mjs";
import { recordIsolationValidation } from "./lib/isolation-validation.mjs";
import { guardRunnerCli, parseRunnerArgs } from "./lib/runner-cli.mjs";
import { declareOutcome, installCrashGuard, runnerOutcome } from "./lib/verdict-outcome.mjs";
import { readJsonSafe, repoRoot as repoRootFrom, SCOPE_STATE } from "./paths.mjs";
import {
  DEFAULT_BOOT_SMOKE,
  DEFAULT_SMOKE_TIMEOUT_MS,
  DEFAULT_SUITE_TIMEOUT_MS,
  DEFAULT_TEST_SUITE,
  featureClaimedFrom,
  runSmoke,
} from "./run-smoke.mjs";
import { EXIT } from "./verdict.mjs";

export const SMOKE_CLI_SPEC = {
  usage:
    "usage: run-smoke.mjs [testPathOrDir] [--record-tests] [--timeout-ms N] [--import-timeout-ms N] [--isolate-user | --shared-user] [--godot-bin <path>]\n" +
    "  --shared-user uses real saves. By default each run gets a private user://.\n" +
    `  default target: ${DEFAULT_BOOT_SMOKE} (boot smoke, ${DEFAULT_SMOKE_TIMEOUT_MS / 1000} s);` +
    ` --record-tests: ${DEFAULT_TEST_SUITE} (suite, ${DEFAULT_SUITE_TIMEOUT_MS / 1000} s)`,
  booleans: ["record-tests", "isolate-user", "shared-user"],
  values: ["godot-bin"], // this program instead of GODOT_BIN ($upgrade-engine)
  timeout: true,
  importTimeout: true, // the warmup import's own budget (default 600 s), never the run's
};

// Pure: is this target THE boot smoke (the only run the progression floor applies to)?
const isBootSmokeTarget = (t) => /(^|[/\\])test_boot_smoke\.gd$/.test(t);

// Pure: argv -> the run's options. Assumes the guard already rejected help/unknown flags.
export function resolveSmokeArgs(argv) {
  const p = parseRunnerArgs(argv, SMOKE_CLI_SPEC);
  const recordTests = p.flags["record-tests"] === true;
  const testPathOrDir = p.positional[0] || (recordTests ? DEFAULT_TEST_SUITE : DEFAULT_BOOT_SMOKE);
  const wholeSuite =
    testPathOrDir === DEFAULT_TEST_SUITE || `${testPathOrDir}/` === DEFAULT_TEST_SUITE;
  const bootSmoke = !recordTests && isBootSmokeTarget(testPathOrDir);
  return {
    recordTests,
    testPathOrDir,
    timeoutMs: p.timeoutMs ?? (recordTests ? DEFAULT_SUITE_TIMEOUT_MS : DEFAULT_SMOKE_TIMEOUT_MS),
    importTimeoutMs: p.importTimeoutMs ?? undefined,
    // The floor belongs to the boot smoke alone: the suite and a single non-boot test file print
    // no [SMOKE-PROGRESS] line and must not be warned (or failed) for it.
    requireProgress: bootSmoke,
    // A focused --record-tests run still checks collection, but proves neither gate section.
    recordSection: recordTests && wholeSuite ? "tests" : bootSmoke ? "smoke" : null,
  };
}

// Boot smoke and GUT can both modify saves. Give each run a private user:// by default.
export function smokeIsolation(argv, env, config) {
  return isolationOptIn(argv, env, config, { defaultOn: true });
}

// Print the result: diagnostics on stderr, exactly ONE JSON object on stdout (I329), so a caller
// can JSON.parse stdout no matter how many warnings the run produced.
export function emitSmokeResult(r, { recordWrite } = {}, io = {}) {
  const log = io.log ?? ((s) => console.log(s));
  const error = io.error ?? ((s) => console.error(s));
  if (recordWrite && !recordWrite.ok)
    error(`[run-smoke] WARNING: could not record the verdict: ${recordWrite.error}`);
  if (r.warning) error(`[run-smoke] WARNING: ${r.warning}`);
  for (const m of r.warnings?.dataErrors ?? []) error(`[run-smoke] allowlist data error: ${m}`);
  if (r.warnings && r.warnings.ok !== true)
    for (const line of r.warnings.offenders ?? [])
      error(`[run-smoke] unallowlisted engine warning: ${line}`);
  if (r.note) error(`[run-smoke] ${r.note}`);
  if (r.status === "timeout")
    error(
      `[run-smoke] TIMEOUT after ${r.elapsedMs} ms — child killed; last output lines in "tail"`,
    );
  log(JSON.stringify(r));
}

// Stamp the run's verify record (and, for an isolated boot smoke, the isolation-validation entry)
// into `recordSection`; a run with no section (recordSection null) writes nothing and returns null.
export function recordSmokeRun(r, { recordSection, repoRoot, projectDir, state = null }) {
  if (!recordSection) return null;
  const record = stampFreshness(
    {
      ok: !!r.ok,
      status: r.status,
      // The mode travels with the record so a narrow boot-only pass can never be read
      // downstream as a full GUT smoke.
      ...(r.mode ? { mode: r.mode } : {}),
      ...(r.full === false ? { full: false } : {}),
      exitCode: r.exitCode ?? null,
      errorCount: r.errorCount ?? null,
      ...(r.collected ? { collected: r.collected } : {}),
      // The warning verdict is gate evidence, not console text: the record carries
      // pass/fail/unverifiable plus the offenders, so a green turn cannot hide them.
      ...(r.warnings ? { warnings: r.warnings } : {}),
      ...(r.progress ? { progress: r.progress } : {}),
      ...(r.note ? { note: r.note } : {}),
      ...(r.isolation ? { isolation: r.isolation } : {}), // broad: true = macOS HOME override
      ...(r.import ? { import: { status: r.import.status, reason: r.import.reason } } : {}),
      ...(r.status === "timeout" ? { elapsedMs: r.elapsedMs, timeoutMs: r.timeoutMs } : {}),
    },
    { featureId: state?.feature?.id ?? readFeatureId(repoRoot), root: repoRoot },
  );
  // Fail-OPEN here (a record-write failure must never trap the runner); the gate fails
  // CLOSED on the missing record.
  const w = writeVerifyRecord(recordSection, record, { root: repoRoot });
  if (r.isolation && recordSection === "smoke")
    recordIsolationValidation(repoRoot, {
      isolation: r.isolation,
      project: path.basename(projectDir),
      smokeOk: r.ok,
    });
  return w;
}

export function main() {
  const argv = process.argv.slice(2);
  const cli = guardRunnerCli(argv, SMOKE_CLI_SPEC); // help / unknown flag exit here, before any spawn
  installCrashGuard("run-smoke"); // a throw past here is tool-failed (exit 4), never verdict-no
  const { recordTests, testPathOrDir, timeoutMs, importTimeoutMs, requireProgress, recordSection } =
    resolveSmokeArgs(argv);
  const repoRoot = repoRootFrom(import.meta.url);
  // The harness .env (GODOT_BIN, ...) stays at the repo root; the game/engine
  // project may live in a subdir (config.gameDir) — that is what Godot's --path
  // must point at. Default gameDir "." keeps projectDir == repoRoot.
  loadEnvInto(repoRoot); // the single config file supplies GODOT_BIN (.env wins over OS env)
  const projectDir = resolveGameRoot(repoRoot);
  // feature-verify.json lives at the REPO root, never under config.gameDir.
  const state = readJsonSafe(path.join(repoRoot, SCOPE_STATE), null);
  runSmoke({
    godotBin: cli.flags["godot-bin"] || process.env.GODOT_BIN || "godot",
    projectDir,
    testPathOrDir,
    featureClaimed: !recordTests && featureClaimedFrom(state),
    requireProgress, // boot smoke only — never the suite or a single non-boot test file
    timeoutMs,
    importTimeoutMs,
    // The suite run's ENTIRE purpose is to prove the suite executed: an unreadable summary
    // there is a failure, not a warning.
    strictCollection: recordTests,
    // A boot-only fallback is meaningless for `--record-tests` (there is no suite without GUT).
    bootOnlyFallback: !recordTests,
    // Per-run private user:// (I099/I172/A31) — see smokeIsolation.
    userDirFn: smokeIsolation(argv, process.env, readConfig(repoRoot))
      ? createIsolatedUserDir
      : null,
  }).then((r) => {
    const w = recordSmokeRun(r, { recordSection, repoRoot, projectDir, state });
    if (recordTests && !recordSection)
      console.error(
        `[run-smoke] focused run of ${testPathOrDir} is not recorded. Run --record-tests without a target for suite evidence.`,
      );
    else if (!recordSection)
      console.error(`[run-smoke] ${testPathOrDir} is not the boot smoke: no verify record written`);
    // pass 0 | verdict-no 1 (the game failed the smoke) | unverifiable 2 | tool-failed 4.
    r.outcome = runnerOutcome(r);
    emitSmokeResult(r, { recordWrite: w });
    process.exit(r.outcome === "pass" ? EXIT.pass : declareOutcome(r.outcome, r.status));
  });
}
