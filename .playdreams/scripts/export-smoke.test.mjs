import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  exportArgs,
  exportSmokeVerdict,
  exportVerdict,
  planTargets,
  scanExportErrors,
} from "./export-smoke.mjs";
import { EXPORT_SMOKE } from "./lib/build-verify-store.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { SCOPE_STATE, STATE_DIR } from "./paths.mjs";

test("exportArgs builds a headless export-debug invocation", () => {
  assert.deepEqual(exportArgs("/proj", "Android", ".export/android/dbg.apk"), [
    "--headless",
    "--path",
    "/proj",
    "--export-debug",
    "Android",
    ".export/android/dbg.apk",
  ]);
});

test("scanExportErrors flags export-template / load failures", () => {
  assert.equal(scanExportErrors("ok\nclean").length, 0);
  assert.ok(scanExportErrors("ERROR: something").length >= 1);
  assert.ok(scanExportErrors("No export template found at ...").length >= 1);
  assert.ok(scanExportErrors("Can't load export template").length >= 1);
});

test("exportVerdict fails on nonzero exit OR export-error lines OR missing artifact", () => {
  assert.equal(exportVerdict({ exitCode: 0, output: "", artifactExists: true }).ok, true);
  assert.equal(exportVerdict({ exitCode: 1, output: "", artifactExists: true }).ok, false);
  assert.equal(
    exportVerdict({ exitCode: 0, output: "ERROR: export template missing", artifactExists: true })
      .ok,
    false,
  );
  assert.equal(exportVerdict({ exitCode: 0, output: "", artifactExists: false }).ok, false);
});

test("planTargets builds declared ∩ buildable; skips the rest with a reason", () => {
  const plan = planTargets({ declared: ["web", "ios"], buildable: ["web", "android"] });
  // web: declared + buildable → build
  assert.deepEqual(
    plan.find((p) => p.target === "web"),
    { target: "web", build: true },
  );
  // ios: declared but not buildable here → skip not-buildable-here
  assert.deepEqual(
    plan.find((p) => p.target === "ios"),
    { target: "ios", build: false, reason: "not-buildable-here" },
  );
  // android: buildable but not declared → skip not-declared
  assert.deepEqual(
    plan.find((p) => p.target === "android"),
    { target: "android", build: false, reason: "not-declared" },
  );
});

// ── THE EXPORT GATE THAT PASSED HAVING BUILT NOTHING ──────────────────────────
// Two paths reported ok:true over zero artifacts. These tests fail against the version whose
// verdict was `results.filter(r => r.build !== false && r.ok === false).length === 0`.

test("NO TARGETS DECLARED is unverifiable, not a pass — it is the state every project starts in", () => {
  const v = exportSmokeVerdict({ declared: null });
  assert.equal(v.status, "unverifiable");
  assert.equal(v.checked, 0);
  assert.match(v.reason, /declares no export targets/);
});

test("EVERY DECLARED TARGET SKIPPED is unverifiable — a box with no templates is not a clean gate", () => {
  const v = exportSmokeVerdict({
    declared: ["web", "android"],
    results: [
      { target: "web", build: false, reason: "not-buildable-here", skipped: true },
      { target: "android", build: false, reason: "not-buildable-here", skipped: true },
    ],
  });
  assert.equal(v.status, "unverifiable", "zero built is never a pass");
  assert.equal(v.checked, 0);
  assert.equal(v.of, 2, "and the denominator names what was declared");
  assert.match(v.reason, /web: not-buildable-here/);
});

test("a real build is a PASS carrying `N of M targets built`", () => {
  const v = exportSmokeVerdict({
    declared: ["web", "android"],
    results: [
      { target: "web", ok: true },
      { target: "android", ok: true },
    ],
  });
  assert.equal(v.status, "pass");
  assert.equal(v.checked, 2);
  assert.equal(v.of, 2);
});

test("a PARTIAL build is unverifiable and says what it skipped", () => {
  const v = exportSmokeVerdict({
    declared: ["web", "android"],
    results: [
      { target: "web", ok: true },
      { target: "android", build: false, reason: "not-buildable-here", skipped: true },
    ],
  });
  assert.equal(v.status, "unverifiable");
  assert.match(v.reason, /android/);
  assert.equal(v.checked, 1);
  assert.equal(v.of, 2);
  assert.match(v.detail, /skipped here: android/);
});

test("omitted or inconclusive rows leave declared targets unverifiable", () => {
  for (const row of [[], [{ target: "android" }], [{ target: "android", build: false }]]) {
    const v = exportSmokeVerdict({
      declared: ["web", "android"],
      results: [{ target: "web", ok: true }, ...row],
    });
    assert.equal(v.status, "unverifiable");
    assert.equal(v.checked, 1);
    assert.match(v.reason, /android/);
  }
});

test("a failed build is a FAIL naming the target, and never counts toward `built`", () => {
  const v = exportSmokeVerdict({
    declared: ["web", "android"],
    results: [
      { target: "web", ok: true },
      { target: "android", ok: false },
    ],
  });
  assert.equal(v.status, "fail");
  assert.equal(v.checked, 1);
  assert.match(v.detail, /failed: android/);
});

test("CLI records skipped targets without persisting command output", () => {
  const cwd = makeTempDir("pd-smoke-cli-");
  mkdirSync(join(cwd, STATE_DIR), { recursive: true });
  const declared = ["web", "android"];
  writeFileSync(join(cwd, SCOPE_STATE), JSON.stringify({ targets: declared }));
  const script = fileURLToPath(new URL("./export-smoke.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [script, cwd], {
    cwd,
    encoding: "utf8",
    env: spawnEnvForTests({
      PATH: "", SystemRoot: process.env.SystemRoot, HARNESS_TELEMETRY: "none",
      GIT_CEILING_DIRECTORIES: cwd, TEMP: cwd, TMP: cwd, HOME: cwd,
    }),
  });
  assert.equal(run.status, 2, run.stderr);
  const { verdict } = JSON.parse(run.stdout);
  assert.equal(verdict.status, "unverifiable");
  assert.match(verdict.reason, /web.*android/);
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, EXPORT_SMOKE), "utf8")), { declared, verdict });
});

test("a buildable-but-UNDECLARED target never inflates the numerator or the denominator", () => {
  const v = exportSmokeVerdict({
    declared: ["web"],
    results: [
      { target: "web", ok: true },
      { target: "android", build: false, reason: "not-declared", skipped: true },
    ],
  });
  assert.equal(v.checked, 1);
  assert.equal(v.of, 1);
  assert.equal(
    v.detail,
    undefined,
    "an undeclared target is not a skip this gate owes an excuse for",
  );
});
