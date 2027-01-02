import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { stampFreshness, writeVerifyRecord } from "./feature-verify-record.mjs";
import { createIsolatedUserDir } from "./lib/isolated-user-dir.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
// The timeout/polish contract lives in its own file (300-line cap); importing it runs it here.
import "./run-smoke-timeout.test.mjs";
import { FEATURE_VERIFY, STATE_DIR } from "./paths.mjs";
import {
  bootOnlyArgs,
  bootOnlyVerdict,
  collectionFloor,
  featureClaimedFrom,
  gutArgs,
  importArgs,
  parseGutTotals,
  parseSmokeProgress,
  progressFloor,
  runSmoke,
  scanBootErrors,
  scanForErrors,
  smokeVerdict,
} from "./run-smoke.mjs";

// A realistic GUT run-summary Totals block (what the collection floor reads).
function totalsBlock({ scripts = 3, tests = 25, passing = 25, failing = 0 } = {}) {
  return [
    "==============================================",
    "= Run Summary",
    "==============================================",
    "- Totals -",
    `Scripts          ${scripts}`,
    `Tests            ${tests}`,
    "Asserts          80 of 80 passed",
    `Passing tests    ${passing}`,
    `Failing tests    ${failing}`,
    "Risky tests      0",
    "Orphans          0",
    "",
  ].join("\n");
}

// A fake Godot child process: emits "close" on the next tick so awaited promises settle.
function fakeChild(exitCode = 0) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => {};
  setImmediate(() => child.emit("close", exitCode));
  return child;
}

test("gutArgs accepts an optional gutCmdPath (default addons/gut/gut_cmdln.gd)", () => {
  assert.ok(gutArgs("/p", "res://x.gd").includes("addons/gut/gut_cmdln.gd"));
  assert.ok(gutArgs("/p", "res://x.gd", "addons/gut2/cmd.gd").includes("addons/gut2/cmd.gd"));
});

test("runSmoke reports gut_missing (distinct from godot_missing) when the addon is absent", async () => {
  const r = await runSmoke({
    godotBin: "godot",
    projectDir: "/proj",
    testPathOrDir: "res://x.gd",
    existsFn: () => false, // GUT addon not installed
    bootOnlyFallback: false, // the fallback is covered by its own tests below
    spawnFn: () => {
      throw new Error("should not spawn when GUT is missing");
    },
  });
  assert.equal(r.status, "gut_missing");
  assert.equal(r.ok, false);
});

test("scanForErrors flags SCRIPT ERROR / ERROR / USER ERROR, ignores warnings + normal lines", () => {
  const out = [
    "[GUT] running test_boot_smoke.gd",
    "SCRIPT ERROR: Invalid access to property 'speed' on a base object of type 'Nil'.",
    "USER WARNING: deprecated thing", // warning — not a failure
    '  ERROR: Condition "!is_inside_tree()" is true.', // indented engine error
    "USER ERROR: custom push_error message",
    "All tests passed",
  ].join("\n");
  const errs = scanForErrors(out);
  assert.equal(errs.length, 3, "SCRIPT ERROR + ERROR + USER ERROR");
  assert.ok(errs[0].startsWith("SCRIPT ERROR:"));
});

test("smokeVerdict fails on a nonzero exit even with clean output", () => {
  assert.equal(smokeVerdict({ exitCode: 1, output: "all good" }).ok, false);
});

test("smokeVerdict fails on error lines even when exit is 0 (the headless gap)", () => {
  const v = smokeVerdict({ exitCode: 0, output: "ok\nSCRIPT ERROR: boom\nmore" });
  assert.equal(v.ok, false);
  assert.equal(v.errorCount, 1);
});

test("smokeVerdict passes on exit 0 + clean output + real totals (progress floor off)", () => {
  // requireProgress:false is the `--record-tests` suite path — no boot smoke, no progress line.
  const v = smokeVerdict({
    exitCode: 0,
    output: `ok\n${totalsBlock({ scripts: 3, tests: 25 })}All tests passed`,
    requireProgress: false,
  });
  assert.deepEqual(v, {
    ok: true,
    exitCode: 0,
    errorCount: 0,
    errors: [],
    collected: { scripts: 3, tests: 25, passing: 25, failing: 0 },
    // The warning floor records its verdict on every run (see smoke-warnings.test.mjs).
    warnings: { status: "pass", ok: true, checked: 0, allowed: 0, offenders: [] },
  });
});

test("smokeVerdict warns (never silently passes) when GUT printed no totals at all", () => {
  const v = smokeVerdict({ exitCode: 0, output: "ok\nAll tests passed", requireProgress: false });
  assert.equal(v.ok, true, "an ad-hoc run is not retro-actively trapped");
  assert.equal(v.collected, undefined);
  assert.match(v.warning, /no run summary/);
});

test("smokeVerdict passes on exit 0 + clean output + a real progress line", () => {
  const v = smokeVerdict({
    exitCode: 0,
    output: "ok\n[SMOKE-PROGRESS] screens=4 stateDelta=true\nAll tests passed",
  });
  assert.equal(v.ok, true);
  assert.equal(v.status, undefined, "not downgraded");
  assert.deepEqual(v.progress, { found: true, screens: 4, stateDelta: true });
});

test("gutArgs uses -gtest for a .gd script and -gdir for a directory", () => {
  assert.ok(gutArgs("/p", "res://tests/test_boot.gd").includes("-gtest=res://tests/test_boot.gd"));
  assert.ok(gutArgs("/p", "res://tests/integration/").includes("-gdir=res://tests/integration/"));
  assert.ok(gutArgs("/p", "res://x.gd").includes("addons/gut/gut_cmdln.gd"));
});

test("importArgs builds the headless --import warmup argv", () => {
  assert.deepEqual(importArgs("/p"), ["--headless", "--path", "/p", "--import"]);
});

test("runSmoke runs the --import warmup pass before the GUT spawn", async () => {
  const calls = [];
  const spawnFn = (_bin, args) => {
    calls.push(args);
    return fakeChild(0);
  };
  const r = await runSmoke({
    godotBin: "godot",
    projectDir: "/proj",
    testPathOrDir: "res://x.gd",
    existsFn: () => true,
    spawnFn,
  });
  assert.equal(calls.length, 2, "warmup import + GUT run");
  assert.deepEqual(calls[0], importArgs("/proj"));
  assert.ok(calls[1].includes("-gexit"), "second spawn is the GUT run");
  assert.equal(r.status, "ran");
  assert.equal(r.ok, true);
});

test("runSmoke with userDirFn passes the isolated env to every spawn and cleans up", async () => {
  const envs = [];
  const spawnFn = (_bin, _args, opts) => {
    envs.push(opts?.env);
    return fakeChild(0);
  };
  let made;
  const userDirFn = () => {
    made = createIsolatedUserDir("win32"); // APPDATA branch, host-independent
    return made;
  };
  const r = await runSmoke({
    godotBin: "godot",
    projectDir: "/proj",
    testPathOrDir: "res://x.gd",
    existsFn: () => true,
    spawnFn,
    userDirFn,
  });
  assert.equal(r.ok, true);
  assert.equal(envs.length, 2, "warmup import + GUT run both spawned");
  assert.ok(
    envs.every((e) => e && e.APPDATA === made.dir),
    "both spawns received the same isolated user-data env",
  );
  assert.ok(!existsSync(made.dir), "the private user dir is removed after the run resolves");
});

test("runSmoke without userDirFn spawns with no env override (unchanged behavior)", async () => {
  const opts = [];
  const spawnFn = (_bin, _args, o) => {
    opts.push(o);
    return fakeChild(0);
  };
  await runSmoke({
    godotBin: "godot",
    projectDir: "/proj",
    testPathOrDir: "res://x.gd",
    existsFn: () => true,
    spawnFn,
  });
  assert.ok(
    opts.every((o) => o === undefined),
    "no third spawn arg when isolation is off",
  );
});

// B07 (I022): the warmup is no longer best-effort — a nonzero import exit means GUT would judge a
// half-imported project, so the smoke stops `import_unverifiable` (exit 2) instead of passing.
test("runSmoke is import_unverifiable when the warmup import pass exits nonzero", async () => {
  let n = 0;
  const spawnFn = () => fakeChild(n++ === 0 ? 1 : 0); // import fails, GUT run would succeed
  const r = await runSmoke({
    godotBin: "godot",
    projectDir: "/proj",
    testPathOrDir: "res://x.gd",
    existsFn: () => true,
    spawnFn,
  });
  assert.equal(r.status, "import_unverifiable");
  assert.equal(r.ok, false);
  assert.equal(n, 1, "GUT is never spawned over an incomplete import");
});

test("runSmoke does not run the warmup import when the GUT addon is missing", async () => {
  const spawnFn = () => {
    throw new Error("should not spawn when GUT is missing");
  };
  const r = await runSmoke({
    godotBin: "godot",
    projectDir: "/proj",
    testPathOrDir: "res://x.gd",
    existsFn: () => false,
    bootOnlyFallback: false,
    spawnFn,
  });
  assert.equal(r.status, "gut_missing");
});

// ── G5: the progression floor (a smoke that verifies nothing is not a pass) ──

test("parseSmokeProgress aggregates every [SMOKE-PROGRESS] line; absent line -> found:false", () => {
  assert.deepEqual(parseSmokeProgress("noise\nmore noise"), {
    found: false,
    screens: null,
    stateDelta: null,
  });
  assert.deepEqual(parseSmokeProgress("[SMOKE-PROGRESS] screens=4 stateDelta=true"), {
    found: true,
    screens: 4,
    stateDelta: true,
  });
  // the soak test and the screen walk each print one: max screens, any proven delta
  assert.deepEqual(
    parseSmokeProgress(
      "[GUT] run\n[SMOKE-PROGRESS] screens=0 stateDelta=true\n[SMOKE-PROGRESS] screens=5 stateDelta=false\n",
    ),
    { found: true, screens: 5, stateDelta: true },
  );
});

test("smokeVerdict: an unfilled scaffold (screens=1 stateDelta=false) is HOLLOW, not a pass", () => {
  const v = smokeVerdict({
    exitCode: 0,
    output: "[GUT] All tests passed\n[SMOKE-PROGRESS] screens=1 stateDelta=false\n",
  });
  assert.equal(v.ok, false, "exit 0 + zero errors is NOT enough — the soak proved nothing");
  assert.equal(v.status, "hollow");
  assert.match(v.note, /stateDelta=false/);
});

test("smokeVerdict: a runtime error still dominates a good progress line (never relabelled hollow)", () => {
  const v = smokeVerdict({
    exitCode: 0,
    output: "SCRIPT ERROR: boom\n[SMOKE-PROGRESS] screens=4 stateDelta=true\n",
  });
  assert.equal(v.ok, false);
  assert.equal(v.errorCount, 1);
  assert.notEqual(v.status, "hollow", "a real error is reported as an error, not as hollowness");
});

test("MN1 migration: NO progress line warns on an ad-hoc run, but HOLLOWS a claimed feature", () => {
  const output = "[GUT] All tests passed"; // an existing project's hand-rolled smoke
  const adhoc = smokeVerdict({ exitCode: 0, output });
  assert.equal(adhoc.ok, true, "existing smokes are not retro-actively trapped");
  assert.match(adhoc.warning, /\[SMOKE-PROGRESS\]/);
  assert.match(adhoc.warning, /boot-smoke SKILL/, "the warning is actionable, not a bare status");

  const claimed = smokeVerdict({ exitCode: 0, output, featureClaimed: true });
  assert.equal(claimed.ok, false, "the floor bites when a feature is actually claimed done");
  assert.equal(claimed.status, "hollow");
  assert.match(claimed.note, /cannot be distinguished from a no-op smoke/);
});

test("progressFloor: screens=0 with a delta is still hollow (nothing was walked)", () => {
  const f = progressFloor({ found: true, screens: 0, stateDelta: true });
  assert.equal(f.ok, false);
  assert.match(f.note, /screens=0/);
});

test("featureClaimedFrom: only a production feature marked done arms the hard floor", () => {
  assert.equal(featureClaimedFrom({ lane: "production", feature: { status: "done" } }), true);
  assert.equal(featureClaimedFrom({ lane: "production", feature: { status: "built" } }), false);
  assert.equal(featureClaimedFrom({ lane: "prototype", feature: { status: "done" } }), false);
  assert.equal(featureClaimedFrom(null), false);
});

test("runSmoke threads featureClaimed/requireProgress into the verdict", async () => {
  const spawnFn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => {
      child.stdout.emit("data", Buffer.from("[GUT] All tests passed\n")); // no progress line
      child.emit("close", 0);
    });
    return child;
  };
  const hollow = await runSmoke({
    godotBin: "godot",
    projectDir: "/proj",
    testPathOrDir: "res://x.gd",
    existsFn: () => true,
    spawnFn,
    featureClaimed: true,
  });
  assert.equal(hollow.ok, false);
  assert.equal(hollow.status, "hollow", "the floor's status overrides 'ran'");

  const suite = await runSmoke({
    godotBin: "godot",
    projectDir: "/proj",
    testPathOrDir: "res://tests/",
    existsFn: () => true,
    spawnFn,
    featureClaimed: true,
    requireProgress: false, // the --record-tests suite run is not a boot smoke
  });
  assert.equal(suite.ok, true);
  assert.equal(suite.status, "ran");
  assert.equal(suite.progress, undefined);
});

// ── I089/I090: the collection floor (a run that collected nothing is not a pass) ──

test("gutArgs passes -ginclude_subdirs with a -gdir selector (and never with -gtest)", () => {
  const dir = gutArgs("/p", "res://tests/");
  assert.ok(dir.includes("-gdir=res://tests/"));
  assert.ok(
    dir.includes("-ginclude_subdirs"),
    "without it GUT walks ONE level and a nested suite is silently skipped",
  );
  assert.ok(
    dir.indexOf("-ginclude_subdirs") < dir.indexOf("-gexit"),
    "the selector flags precede -gexit",
  );
  const one = gutArgs("/p", "res://tests/test_boot.gd");
  assert.ok(!one.includes("-ginclude_subdirs"), "meaningless for a single -gtest script");
});

test("parseGutTotals reads the Totals block; 'Passing tests' is never read as 'Tests'", () => {
  const t = parseGutTotals(totalsBlock({ scripts: 51, tests: 312, passing: 310, failing: 2 }));
  assert.deepEqual(t, { found: true, scripts: 51, tests: 312, passing: 310, failing: 2 });
  // Decorated / logger-prefixed lines still parse.
  const decorated = parseGutTotals("[GUT] | Scripts: 4\n[GUT] | Tests: 9\n");
  assert.equal(decorated.scripts, 4);
  assert.equal(decorated.tests, 9);
  // No summary at all.
  assert.deepEqual(parseGutTotals("[GUT] running\nAll tests passed"), {
    found: false,
    scripts: null,
    tests: null,
    passing: null,
    failing: null,
  });
});

test("collectionFloor: zero scripts / zero tests ALWAYS fail; missing summary is graded", () => {
  const zeroScripts = collectionFloor({ found: true, scripts: 0, tests: 0 });
  assert.equal(zeroScripts.ok, false);
  assert.equal(zeroScripts.status, "no_tests");
  assert.match(zeroScripts.note, /-ginclude_subdirs/);

  const zeroTests = collectionFloor({ found: true, scripts: 2, tests: 0 });
  assert.equal(zeroTests.ok, false, "scripts collected but no test executed is still vacuous");
  assert.equal(zeroTests.status, "no_tests");

  assert.equal(collectionFloor({ found: true, scripts: 1, tests: 1 }).ok, true);
  // Missing summary: lax warns, strict (the --record-tests suite run) fails.
  assert.equal(collectionFloor({ found: false }).ok, true);
  assert.match(collectionFloor({ found: false }).warning, /no run summary/);
  assert.equal(collectionFloor({ found: false }, { strict: true }).ok, false);
  assert.equal(collectionFloor({ found: false }, { strict: true }).status, "no_tests");
});

test("I089: exit 0 + 'All tests passed' over ZERO collected tests is a FAILURE, not a pass", () => {
  const v = smokeVerdict({
    exitCode: 0,
    output: `${totalsBlock({ scripts: 0, tests: 0, passing: 0 })}All tests passed`,
    requireProgress: false,
  });
  assert.equal(v.ok, false, "a gate that cannot fail is worse than no gate");
  assert.equal(v.status, "no_tests");
  assert.deepEqual(v.collected, { scripts: 0, tests: 0, passing: 0, failing: 0 });
});

test("I090: the collected counts ride along on EVERY verdict, so a dropped script is visible", () => {
  // "All tests passed" with the BASELINE pass total — the only signal is scripts 51 -> 50.
  const before = smokeVerdict({
    exitCode: 0,
    output: `${totalsBlock({ scripts: 51, tests: 312, passing: 312 })}All tests passed`,
    requireProgress: false,
  });
  const after = smokeVerdict({
    exitCode: 0,
    output: `${totalsBlock({ scripts: 50, tests: 312, passing: 312 })}All tests passed`,
    requireProgress: false,
  });
  assert.equal(before.ok, true);
  assert.equal(after.ok, true, "both runs are green — only the recorded counts differ");
  assert.equal(before.collected.scripts, 51);
  assert.equal(after.collected.scripts, 50, "the record makes the skipped file visible");
});

test("smokeVerdict: strictCollection fails a run whose summary could not be read", () => {
  const v = smokeVerdict({
    exitCode: 0,
    output: "All tests passed",
    requireProgress: false,
    strictCollection: true,
  });
  assert.equal(v.ok, false);
  assert.equal(v.status, "no_tests");
});

test("smokeVerdict: a real runtime error still dominates the collection floor", () => {
  const v = smokeVerdict({
    exitCode: 0,
    output: `SCRIPT ERROR: boom\n${totalsBlock({ scripts: 0, tests: 0 })}`,
    requireProgress: false,
  });
  assert.equal(v.ok, false);
  assert.equal(v.errorCount, 1);
  assert.notEqual(v.status, "no_tests", "an error is reported as an error");
});

test("smokeVerdict: collection failure outranks the progression floor", () => {
  const v = smokeVerdict({
    exitCode: 0,
    output: `${totalsBlock({ scripts: 0, tests: 0 })}[SMOKE-PROGRESS] screens=4 stateDelta=true\n`,
  });
  assert.equal(v.ok, false);
  assert.equal(v.status, "no_tests", "executing nothing is the more fundamental failure");
});

// ── I050: the boot-only fallback (a project without GUT still gets a runtime gate) ──

test("bootOnlyArgs boots the main scene headless and quits after N iterations", () => {
  assert.deepEqual(bootOnlyArgs("/p", 180), ["--headless", "--path", "/p", "--quit-after", "180"]);
});

test("scanBootErrors catches the boot faults Godot prints WITHOUT an ERROR: prefix", () => {
  const out = [
    "Godot Engine v4.7",
    "SCRIPT ERROR: Invalid access to property 'x'",
    "  Attempt to call function 'start' in base 'null instance' on a null instance.",
    "Nonexistent function 'setup' in base 'Node'.",
    "USER WARNING: fine",
    "boot complete",
  ].join("\n");
  const errs = scanBootErrors(out);
  assert.equal(errs.length, 3);
  assert.equal(scanBootErrors("Godot Engine v4.7\nboot complete").length, 0);
});

test("bootOnlyVerdict is a PASS on a clean boot but is never labelled a full smoke", () => {
  const ok = bootOnlyVerdict({ exitCode: 0, output: "Godot Engine v4.7\nboot ok\n" });
  assert.equal(ok.ok, true);
  assert.equal(ok.status, "boot_only");
  assert.equal(ok.mode, "boot_only");
  assert.equal(ok.full, false, "must never be mistakable for a full smoke");
  assert.equal(ok.gut, "missing");
  assert.match(ok.note, /NOT a full boot-smoke/);

  const bad = bootOnlyVerdict({ exitCode: 0, output: "Nonexistent function 'go' in base 'Node'." });
  assert.equal(bad.ok, false, "the headless exit-0-on-runtime-error gap is closed here too");
  assert.equal(bad.errorCount, 1);
  assert.equal(bootOnlyVerdict({ exitCode: 1, output: "clean" }).ok, false);
});

test("runSmoke falls back to a boot-only run when the GUT addon is absent", async () => {
  const calls = [];
  const r = await runSmoke({
    godotBin: "godot",
    projectDir: "/proj",
    testPathOrDir: "res://tests/",
    existsFn: () => false, // no addons/gut
    spawnFn: (_bin, args) => {
      calls.push(args);
      return fakeChild(0);
    },
  });
  assert.deepEqual(calls, [bootOnlyArgs("/proj")], "one plain headless boot — no GUT, no import");
  assert.equal(r.status, "boot_only");
  assert.equal(r.full, false);
  assert.equal(r.ok, true, "I050: the gate is satisfiable in a project that never installed GUT");
});

test("runSmoke boot-only fails on a boot-path fault (it is a real gate, not a rubber stamp)", async () => {
  const spawnFn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => {
      child.stderr.emit("data", Buffer.from("SCRIPT ERROR: boom at boot\n"));
      child.emit("close", 0);
    });
    return child;
  };
  const r = await runSmoke({
    godotBin: "godot",
    projectDir: "/proj",
    testPathOrDir: "res://tests/",
    existsFn: () => false,
    spawnFn,
  });
  assert.equal(r.status, "boot_only");
  assert.equal(r.ok, false);
  assert.equal(r.errorCount, 1);
});

test("runSmoke keeps gut_missing when the boot-only fallback is off (the --record-tests path)", async () => {
  const r = await runSmoke({
    godotBin: "godot",
    projectDir: "/proj",
    testPathOrDir: "res://tests/",
    existsFn: () => false,
    bootOnlyFallback: false,
    spawnFn: () => {
      throw new Error("should not spawn");
    },
  });
  assert.equal(r.status, "gut_missing");
  assert.equal(
    r.ok,
    false,
    "there is no suite to run without GUT — a boot proves nothing about it",
  );
});

// ── G1: the record is TOOL-AUTHORED (what main() persists) ──

test("the smoke/tests records land in feature-verify.json, freshness-stamped", () => {
  const root = makeTempDir("pd-smoke-");
  mkdirSync(path.join(root, STATE_DIR), { recursive: true });
  const now = () => new Date("2026-07-13T09:00:00.000Z");
  try {
    const r = smokeVerdict({
      exitCode: 0,
      output: "[SMOKE-PROGRESS] screens=4 stateDelta=true\n",
    });
    writeVerifyRecord(
      "smoke",
      stampFreshness(
        {
          ok: r.ok,
          status: r.status ?? "ran",
          exitCode: r.exitCode,
          errorCount: r.errorCount,
          progress: r.progress,
        },
        { featureId: "F-3", now },
      ),
      { root },
    );
    const suite = smokeVerdict({ exitCode: 1, output: "1 failing", requireProgress: false });
    writeVerifyRecord(
      "tests",
      stampFreshness({ ok: suite.ok, exitCode: suite.exitCode }, { featureId: "F-3", now }),
      { root },
    );
    const state = JSON.parse(readFileSync(path.join(root, FEATURE_VERIFY), "utf8"));
    assert.deepEqual(state.smoke, {
      ok: true,
      status: "ran",
      exitCode: 0,
      errorCount: 0,
      progress: { found: true, screens: 4, stateDelta: true },
      featureId: "F-3",
      ranAt: "2026-07-13T09:00:00.000Z",
    });
    assert.equal(state.tests.ok, false, "a red suite records tests.ok:false — never hand-typed");
    assert.equal(state.tests.featureId, "F-3");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the record carries the collected counts and the run MODE (a boot_only pass is labelled)", () => {
  const root = makeTempDir("pd-smoke-mode-");
  mkdirSync(path.join(root, STATE_DIR), { recursive: true });
  const now = () => new Date("2026-08-13T09:00:00.000Z");
  // main()'s record composition, verbatim in shape.
  const compose = (r) =>
    stampFreshness(
      {
        ok: !!r.ok,
        status: r.status,
        ...(r.mode ? { mode: r.mode } : {}),
        ...(r.full === false ? { full: false } : {}),
        exitCode: r.exitCode ?? null,
        errorCount: r.errorCount ?? null,
        ...(r.collected ? { collected: r.collected } : {}),
        ...(r.note ? { note: r.note } : {}),
      },
      { featureId: "F-9", now },
    );
  try {
    const suite = smokeVerdict({
      exitCode: 0,
      output: `${totalsBlock({ scripts: 12, tests: 88, passing: 88 })}All tests passed`,
      requireProgress: false,
    });
    writeVerifyRecord("tests", compose({ status: "ran", mode: "gut", full: true, ...suite }), {
      root,
    });
    const boot = bootOnlyVerdict({ exitCode: 0, output: "boot ok" });
    writeVerifyRecord("smoke", compose(boot), { root });

    const state = JSON.parse(readFileSync(path.join(root, FEATURE_VERIFY), "utf8"));
    assert.deepEqual(state.tests.collected, {
      scripts: 12,
      tests: 88,
      passing: 88,
      failing: 0,
    });
    assert.equal(state.tests.mode, "gut");
    assert.equal(state.smoke.status, "boot_only");
    assert.equal(state.smoke.mode, "boot_only");
    assert.equal(state.smoke.full, false, "a downstream reader can tell the two apart");
    assert.match(state.smoke.note, /NOT a full boot-smoke/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
