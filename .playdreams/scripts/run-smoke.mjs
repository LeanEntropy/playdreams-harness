import "./lib/script-run.mjs";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_IMPORT_TIMEOUT_MS, importFailure, runGodotImport } from "./lib/godot-import.mjs";
import { parseGutTotals } from "./lib/gut-totals.mjs";
import { withIsolatedUser } from "./lib/isolated-user-dir.mjs";
import { spawnSmokeChild, superviseChild } from "./lib/smoke-child.mjs";
import { timeLimits } from "./lib/time-limits.mjs";
import { ERROR_RE, runBootOnly } from "./run-smoke-boot-only.mjs";
import { defaultWarningAllowlist, warningVerdict } from "./smoke-warnings.mjs";

// Godot "test like a user" smoke runner — the safety net over `godot --headless`'s
// exit-0-on-runtime-error gap (godotengine/godot#85062): the engine prints a SCRIPT ERROR
// and keeps running, exiting 0. This runs a GUT boot-and-soak test headless and FAILS if the
// GUT exit code is nonzero OR any output line looks like a Godot runtime error
// (SCRIPT ERROR / ERROR / USER ERROR).
//
// WARNING FLOOR: push_warning / USER WARNING / WARNING lines are ALSO consumed (smoke-warnings.mjs).
// They used to be scanned by nothing, so a game emitting real runtime warnings passed this gate
// green and shipped visibly broken. Every warning line must now be explicitly tolerated by the
// DATA allowlist (.playdreams/scripts/smoke-warning-allowlist.json + the project's
// config.json -> smokeWarnings.allow); anything else FAILS the smoke, and an unreadable allowlist
// is `unverifiable` (never a pass). The verdict travels in the feature-verify.json `smoke` record
// as `warnings`, so it is gate evidence rather than console text.
// The pure fns (scanForErrors / smokeVerdict / parseSmokeProgress / gutArgs) are unit-tested.
//
// PROGRESSION FLOOR (G5): a smoke that walks nothing still exits 0 — "ok:true" on a scaffold
// whose TODOs were never filled. The soak test therefore prints a machine line
//   [SMOKE-PROGRESS] screens=<n> stateDelta=<true|false>
// which this runner scans (the same line-scan shape as scanForErrors). An explicit
// `stateDelta=false` is a HOLLOW smoke and is refused; an ABSENT line is a warning on an
// ad-hoc run (existing projects keep passing) and only downgrades to hollow when a feature
// is actually being claimed done.

//
// COLLECTION FLOOR (I089/I090): a GUT run that collected NOTHING still exits 0 — "tests green"
// over zero executed tests, and a merge that leaves one test file unparseable (an unregistered
// class_name) is invisible because the pass TOTAL stays correct while the SCRIPT count silently
// drops. The runner therefore parses GUT's run-summary totals and refuses a run that collected
// no scripts / no tests, and records the counts so a vacuous pass is visible rather than silent.
// `-ginclude_subdirs` is passed with every -gdir selector — without it GUT walks ONE directory
// level and a whole nested suite is skipped without a word.
//
// BOOT-ONLY FALLBACK (I050): a project with no addons/gut used to be unable to satisfy the gate
// at all (`gut_missing`, ok:false). It now falls back to a plain headless boot of the declared
// main scene + an error scan — a real, if narrower, runtime gate. The result is labelled
// `status:"boot_only"`, `mode:"boot_only"`, `full:false` so it can never be read as a full smoke.
// It lives in run-smoke-boot-only.mjs (300-line cap) and runs the stale-only import warmup first.

const PROGRESS_RE = /^\[SMOKE-PROGRESS\]\s+(.*)$/;
// ANSI CSI escapes (a coloured logger prefix) — stripped before the progress match (I165).
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching the ESC byte is the point.
const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

export const PROGRESS_LINE_EXAMPLE = "[SMOKE-PROGRESS] screens=4 stateDelta=true";
export const PROGRESS_MISSING_NOTE =
  "boot-smoke emitted no [SMOKE-PROGRESS] line — add " +
  'print("[SMOKE-PROGRESS] screens=%d stateDelta=%s" % [screens_walked, str(delta).to_lower()])' +
  ' to the soak test (see the boot-smoke SKILL, "Progression floor"); a missing line cannot be' +
  " distinguished from a no-op smoke.";

export const TOTALS_MISSING_NOTE =
  "GUT printed no run summary — the collected script/test counts could not be read, so this run " +
  "is NOT evidence that any test executed. Check that the GUT run reached its summary (run it " +
  "directly with -gdir=<dir> -ginclude_subdirs -gexit and read the Totals block).";

// Pure: the runtime-error lines in combined process output (the gate fails if non-empty).
export function scanForErrors(output) {
  return String(output)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => ERROR_RE.test(l));
}

// parseGutTotals lives in lib/gut-totals.mjs (line budget); re-exported for existing callers.
export { parseGutTotals };

// Pure: the collection floor (I089/I090). Zero collected scripts or zero collected tests is
// ALWAYS a failure — a gate that cannot fail is worse than no gate. A missing summary is graded:
// `strict` (the --record-tests suite run, or a claimed feature) fails; an ad-hoc run warns, so an
// existing project on an unexpected GUT output format is not retro-actively trapped.
export function collectionFloor(totals, { strict = false } = {}) {
  if (totals?.found !== true) {
    return strict
      ? { ok: false, status: "no_tests", note: TOTALS_MISSING_NOTE }
      : { ok: true, warning: TOTALS_MISSING_NOTE };
  }
  if (!(totals.scripts >= 1))
    return {
      ok: false,
      status: "no_tests",
      note: `GUT collected ${totals.scripts} test scripts — the run executed nothing. Check the -gdir path and that -ginclude_subdirs is passed (GUT does not recurse by default); a parse failure in a test file also drops it from the script count silently.`,
    };
  if (!(totals.tests >= 1))
    return {
      ok: false,
      status: "no_tests",
      note: `GUT collected ${totals.scripts} script(s) but ${totals.tests} tests — a green exit over zero tests is a vacuous pass, not a gate.`,
    };
  return { ok: true };
}

// Pure: the soak's self-reported progression evidence, aggregated over every [SMOKE-PROGRESS]
// line (the soak test and the screen walk each print one). screens = the max reported;
// stateDelta = true if ANY line proved a real state delta. Absent line -> { found:false }.
export function parseSmokeProgress(output) {
  const lines = String(output)
    .split(/\r?\n/)
    .map((l) => l.replace(ANSI_RE, "").trim())
    .filter((l) => PROGRESS_RE.test(l));
  if (lines.length === 0) return { found: false, screens: null, stateDelta: null };
  let screens = 0;
  let stateDelta = false;
  for (const line of lines) {
    const body = line.match(PROGRESS_RE)[1];
    const s = body.match(/\bscreens=(\d+)\b/);
    if (s) screens = Math.max(screens, Number(s[1]));
    if (/\bstateDelta=true\b/i.test(body)) stateDelta = true;
  }
  return { found: true, screens, stateDelta };
}

// Pure: the progression floor. `featureClaimed` scopes the hard downgrade of a MISSING line to
// the moment a feature is actually claimed done (migration rule — existing hand-rolled smokes
// that never print the line keep passing an ad-hoc run, with a loud, actionable warning).
export function progressFloor(progress, { featureClaimed = false } = {}) {
  if (progress?.found !== true) {
    return featureClaimed
      ? { ok: false, status: "hollow", note: PROGRESS_MISSING_NOTE }
      : { ok: true, warning: PROGRESS_MISSING_NOTE };
  }
  if (progress.stateDelta !== true)
    return {
      ok: false,
      status: "hollow",
      note: `boot-smoke reported stateDelta=false — the soak proved no runtime state changed (screens=${progress.screens}). A smoke that walks nothing is not a pass: fill the boot-smoke TODO(project) blanks and register a GameState provider.`,
    };
  if (!(progress.screens >= 1))
    return {
      ok: false,
      status: "hollow",
      note: `boot-smoke reported screens=${progress.screens} — no screen was walked. Fill SCREENS in the boot-smoke scaffold.`,
    };
  return { ok: true };
}

// Pure: pass/fail from the GUT exit code + scanned errors (belt-and-suspenders — GUT's -gexit
// gives a real exit code, the scan closes the gap where a runtime error logs but exit stays 0),
// then the G5 progression floor on top. A REAL failure always dominates (it is never relabelled
// "hollow"). `requireProgress:false` skips the floor entirely — used for the `--record-tests`
// suite run, which is not a boot smoke and prints no progress line.
export function smokeVerdict({
  exitCode,
  output,
  featureClaimed = false,
  requireProgress = true,
  strictCollection = false,
  warningAllowlist = undefined,
}) {
  const errors = scanForErrors(output);
  const v = {
    ok: exitCode === 0 && errors.length === 0,
    exitCode,
    errorCount: errors.length,
    errors,
  };
  // The warning verdict is recorded on EVERY run (pass or fail) — an unread warning is
  // exactly what this floor exists to stop, so it must travel with the record either way.
  v.warnings = warningVerdict({
    output,
    allowlist: warningAllowlist ?? defaultWarningAllowlist(),
  });
  // The collected counts are recorded on EVERY run (pass or fail) — a vacuous pass is only
  // visible if the numbers travel with the verdict.
  const totals = parseGutTotals(output);
  if (totals.found)
    v.collected = {
      scripts: totals.scripts,
      tests: totals.tests,
      passing: totals.passing,
      failing: totals.failing,
    };
  if (requireProgress) v.progress = parseSmokeProgress(output);
  // Exit 0 while GUT's own summary counts failing tests: the two disagree, so never a pass.
  if (v.ok && totals.failing > 0)
    Object.assign(v, { ok: false, status: "failing_tests", note: "exit 0 over failing tests" });
  if (!v.ok) return v; // a runtime error / nonzero exit dominates every floor
  // The WARNING floor: a warning nobody declared benign is a real product defect, so it outranks
  // the gate-shape floors below. `unverifiable` (unreadable allowlist) is not a pass either.
  if (v.warnings.ok !== true) {
    v.ok = false;
    v.status = v.warnings.status === "unverifiable" ? "warnings_unverifiable" : "warnings";
    v.note = v.warnings.note;
    return v;
  }
  // Collection first: a run that executed nothing is a more fundamental failure than a
  // run that walked nothing.
  // `strict` is NOT tied to featureClaimed: the claimed-feature ladder belongs to the progression
  // floor (which owns the migration hedge). Zero collected is unconditional either way.
  const coll = collectionFloor(totals, { strict: strictCollection });
  if (!coll.ok) {
    v.ok = false;
    v.status = coll.status;
    v.note = coll.note;
    return v;
  }
  if (coll.warning) v.warning = coll.warning;
  if (!requireProgress) return v;
  const floor = progressFloor(v.progress, { featureClaimed });
  if (!floor.ok) {
    v.ok = false;
    v.status = floor.status;
    v.note = floor.note;
  } else if (floor.warning) {
    v.warning = v.warning ? `${v.warning} | ${floor.warning}` : floor.warning;
  }
  return v;
}

// Pure: is a feature actually being CLAIMED right now? Only then does a missing progress line
// harden from a warning into a hollow failure (the same condition the Stop gate keys on).
export function featureClaimedFrom(state) {
  return (state?.lane ?? "production") === "production" && state?.feature?.status === "done";
}

// Build the GUT headless argv for a single test script (.gd) or a directory.
// gutCmdPath is parameterized (default addons/gut/gut_cmdln.gd) — the addon location
// is a project install, not guaranteed to exist (the harness ships no addons/gut/).
export const DEFAULT_GUT_CMD = "addons/gut/gut_cmdln.gd";
export function gutArgs(projectDir, testPathOrDir, gutCmdPath = DEFAULT_GUT_CMD) {
  const isDir = !testPathOrDir.endsWith(".gd");
  const sel = isDir ? `-gdir=${testPathOrDir}` : `-gtest=${testPathOrDir}`;
  const args = ["--headless", "--path", projectDir, "-s", gutCmdPath, sel];
  // GUT walks ONE directory level by default — without this a whole nested suite is skipped
  // and the run still exits 0 (I089). Meaningless for a single -gtest script, so dir-only.
  if (isDir) args.push("-ginclude_subdirs");
  args.push("-gexit");
  return args;
}

// The warmup import pass lives in lib/godot-import.mjs (shared by every Godot runner): its OWN
// timeout, an exit-code + class-cache completeness check, and `unverifiable` on an incomplete pass.
// importArgs is re-exported so existing callers keep this import site.
export { importArgs } from "./lib/godot-import.mjs";
// The boot-only fallback's pure fns are re-exported so existing callers keep this import site.
export {
  BOOT_ONLY_NOTE,
  BOOT_ONLY_QUIT_AFTER,
  bootOnlyArgs,
  bootOnlyVerdict,
  scanBootErrors,
} from "./run-smoke-boot-only.mjs";

// Launch the GUT run and resolve a verdict. `spawnFn`/`existsFn` injectable for testing.
// Result: {
//   status: "ran"       — a real GUT run (may be downgraded to "hollow"/"no_tests" by a floor)
//         | "boot_only" — NO GUT in the project: a plain headless boot + error scan only.
//                         Carries mode:"boot_only", full:false, gut:"missing". It is a REAL
//                         runtime gate but a NARROWER one — never read it as a full smoke.
//         | "hollow"    — the soak proved no state progression (G5)
//         | "no_tests"  — GUT collected zero scripts/tests, or printed no summary on a strict run
//         | "timeout"   — killed after timeoutMs; carries elapsedMs + tail (last 40 lines), no output
//         | "import_unverifiable" — the warmup import did not complete (carries `import`); exit 2
//         | "godot_missing" | "gut_missing",
//   ok, exitCode?, errorCount?, errors?, output?, collected?, progress?, note?, warning?
// }
export function runSmoke({
  godotBin,
  projectDir,
  testPathOrDir,
  gutCmdPath = DEFAULT_GUT_CMD,
  timeoutMs = DEFAULT_SMOKE_TIMEOUT_MS,
  importTimeoutMs = DEFAULT_IMPORT_TIMEOUT_MS,
  spawnFn: spawnFnRaw = spawnSmokeChild,
  existsFn = existsSync,
  featureClaimed = false,
  requireProgress = true,
  strictCollection = false,
  bootOnlyFallback = true,
  userDirFn = null, // per-run isolated user:// factory; null = none (idx37, see withIsolatedUser)
}) {
  const { spawnFn, finalize } = withIsolatedUser(userDirFn, spawnFnRaw);
  const run = new Promise((resolve) => {
    // Preflight: the GUT addon must be installed in the project (it isn't shipped).
    if (!existsFn(path.join(projectDir, gutCmdPath))) {
      if (!bootOnlyFallback) {
        resolve({
          status: "gut_missing",
          ok: false,
          note: `GUT addon not found at ${gutCmdPath} — install it into the project (addons/gut/).`,
        });
        return;
      }
      // I050: a project without GUT still gets a real (narrower) runtime gate rather than a
      // gate it structurally cannot satisfy.
      // B07: the shared import warmup runs first here too (stale cache only), inside runBootOnly.
      runBootOnly({ godotBin, projectDir, spawnFn, timeoutMs, gutCmdPath, importTimeoutMs }).then(
        resolve,
      );
      return;
    }
    // The warmup has its OWN budget (never the run's) and an incomplete pass stops the run
    // `import_unverifiable`: GUT over a half-imported project would fail on unregistered classes.
    runGodotImport({ godotBin, projectDir, spawnFn, timeoutMs: importTimeoutMs }).then((imp) => {
      if (!imp.ok) {
        resolve(importFailure(imp));
        return;
      }
      let child;
      try {
        child = spawnFn(godotBin, gutArgs(projectDir, testPathOrDir, gutCmdPath));
      } catch (e) {
        resolve({ status: "godot_missing", ok: false, stderr: String(e) });
        return;
      }

      superviseChild(child, {
        timeoutMs,
        onClose: (code, out) => ({
          status: "ran",
          mode: "gut",
          full: true,
          output: out,
          // smokeVerdict may downgrade `status` to "hollow" (G5) or "no_tests" (collection
          // floor) — it is spread AFTER "ran" deliberately, so the floor's verdict wins.
          ...smokeVerdict({
            exitCode: code ?? 1,
            output: out,
            featureClaimed,
            requireProgress,
            strictCollection,
          }),
        }),
      }).then(resolve);
    });
  });
  return finalize(run);
}

export const DEFAULT_BOOT_SMOKE = "res://tests/integration/test_boot_smoke.gd";
export const DEFAULT_TEST_SUITE = "res://tests/";
// Limits (lib/time-limits.mjs): one start of the game, and the --record-tests suite.
export const DEFAULT_SMOKE_TIMEOUT_MS = timeLimits().startMs;
export const DEFAULT_SUITE_TIMEOUT_MS = timeLimits().totalMs;
// CLI: run-smoke.mjs [testPathOrDir] [--record-tests] [--timeout-ms N] [--isolate-user]. The driver (argv, runSmoke, record) lives in
// run-smoke-cli.mjs (300-line cap); it statically imports this module, so the entry guard reaches it
// by dynamic import to avoid a cycle. Both records stay TOOL-AUTHORED (G1).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  import("./run-smoke-cli.mjs").then((m) => m.main());
}
