// Phase 2.2: an intended "no" (verdict-no, exit 1) is kept apart from a tool that failed to answer
// (tool-failed, exit 4) — in the outcome field, the exit code and the tool-run row.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { encodePng } from "../png-codec.mjs";
import { runCapture } from "../run-capture.mjs";
import { runSmoke, smokeVerdict } from "../run-smoke.mjs";
import { EXIT, verdict } from "../verdict.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";
import {
  declareOutcome,
  installCrashGuard,
  OUTCOME_EXIT,
  outcomeOfVerdict,
  reportOutcome,
  runnerOutcome,
  SCRIPT_OUTCOME,
  withOutcome,
} from "./verdict-outcome.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const QA_CLI = path.join(here, "..", "jen-asset-qa.mjs");
const fakeProc = () => Object.assign(new EventEmitter(), { exitCode: undefined });

test("the exit map keeps both non-pass outcomes non-zero and distinct; 1/2 unchanged", () => {
  assert.deepEqual(OUTCOME_EXIT, { pass: 0, "verdict-no": 1, unverifiable: 2, "tool-failed": 4 });
  assert.equal(OUTCOME_EXIT["verdict-no"], EXIT.fail);
  assert.equal(OUTCOME_EXIT.unverifiable, EXIT.unverifiable);
  assert.ok(!Object.values(EXIT).includes(OUTCOME_EXIT["tool-failed"]), "4 collides with no EXIT");
});

test("declareOutcome leaves a row-ready outcome on the process; pass/unverifiable keep old words", () => {
  const p = fakeProc();
  assert.equal(declareOutcome("verdict-no", "rejected", p), 1);
  assert.deepEqual(p[SCRIPT_OUTCOME], { outcome: "verdict-no", failReason: "rejected" });
  assert.equal(declareOutcome("tool-failed", "free text is dropped", p), 4);
  assert.deepEqual(p[SCRIPT_OUTCOME], { outcome: "tool-failed" });
  assert.equal(declareOutcome("pass", "ok", p), 0);
  assert.deepEqual(p[SCRIPT_OUTCOME], { outcome: "ok" });
  assert.equal(declareOutcome("unverifiable", "x", p), 2);
  assert.deepEqual(p[SCRIPT_OUTCOME], { outcome: "other", failReason: "exit:2" });
  assert.throws(() => declareOutcome("fail", undefined, p), /unknown outcome/);
});

test("reportOutcome: a tagged fail exits by its outcome; an untagged fail keeps verdict.mjs's code", () => {
  const lines = [];
  const rep = (_t, v) => {
    lines.push(v.status);
    return EXIT[v.status];
  };
  const fail = verdict({ status: "fail", reason: "r" });
  const p = fakeProc();
  assert.equal(reportOutcome(rep, "t", withOutcome(fail, "tool-failed", "write-failed"), p), 4);
  assert.equal(p[SCRIPT_OUTCOME].failReason, "write-failed");
  assert.equal(reportOutcome(rep, "t", withOutcome(fail, "verdict-no", "rejected"), p), 1);
  const q = fakeProc();
  assert.equal(reportOutcome(rep, "t", fail, q), 1, "a usage fail is untouched");
  assert.equal(q[SCRIPT_OUTCOME], undefined, "and declares nothing");
  assert.equal(outcomeOfVerdict(verdict({ status: "pass", checked: 1, of: 1 })), "pass");
  assert.ok(Object.isFrozen(withOutcome(fail, "verdict-no")));
});

const fakeChild = () => {
  const c = new EventEmitter();
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.kill = () => true;
  return c;
};

test("run-capture results: a game that never shot is verdict-no; no Godot is tool-failed", async () => {
  const c = fakeChild();
  const base = { godotBin: "g", projectDir: "/p", scene: "s", label: "x", drainGraceMs: 0 };
  const statusFn = () => ({ stale: false });
  const p = runCapture({ ...base, statusFn, spawnFn: () => c });
  c.emit("close", 0);
  assert.equal(runnerOutcome(await p), "verdict-no");
  const missing = await runCapture({
    ...base,
    statusFn,
    spawnFn: () => {
      throw new Error("ENOENT");
    },
  });
  assert.equal(runnerOutcome(missing), "tool-failed");
  for (const status of ["blank", "wrong-size", "runtime_errors", "error"])
    assert.equal(runnerOutcome({ status }), "verdict-no", status);
  for (const status of ["timeout", "unverified"])
    assert.equal(runnerOutcome({ status }), "tool-failed", status);
  assert.equal(runnerOutcome({ status: "ok" }), "pass");
  assert.equal(runnerOutcome({ status: "import_unverifiable" }), "unverifiable");
});

test("run-smoke results: runtime errors are verdict-no; a missing GUT is tool-failed", async () => {
  const ran = { status: "ran", ...smokeVerdict({ exitCode: 1, output: "SCRIPT ERROR: boom" }) };
  assert.equal(runnerOutcome(ran), "verdict-no");
  const gut = await runSmoke({
    godotBin: "g",
    projectDir: "/p",
    testPathOrDir: "res://x.gd",
    existsFn: () => false,
    bootOnlyFallback: false,
  });
  assert.equal(gut.status, "gut_missing");
  assert.equal(runnerOutcome(gut), "tool-failed");
  for (const status of ["hollow", "no_tests", "failing_tests", "warnings", "boot_only"])
    assert.equal(runnerOutcome({ ok: false, status }), "verdict-no", status);
  for (const status of ["timeout", "godot_missing", "warnings_unverifiable"])
    assert.equal(runnerOutcome({ ok: false, status }), "tool-failed", status);
  assert.equal(runnerOutcome({ ok: false, status: "import_unverifiable" }), "unverifiable");
  assert.equal(runnerOutcome({ ok: true, status: "boot_only" }), "pass");
});

test("installCrashGuard: an uncaught throw exits 4 and declares tool-failed", () => {
  const dir = makeTempDir("pd-vo-");
  const script = path.join(dir, "crash.mjs");
  const lib = pathToFileURL(path.join(here, "verdict-outcome.mjs")).href;
  writeFileSync(
    script,
    `import { installCrashGuard } from ${JSON.stringify(lib)};\ninstallCrashGuard("t");\nthrow new TypeError("boom");\n`,
  );
  const r = spawnSync(process.execPath, [script], {
    windowsHide: true,
    env: spawnEnvForTests(),
    encoding: "utf8",
  });
  assert.equal(r.status, 4, r.stderr);
  assert.match(r.stderr, /\[t\] TOOL-FAILED: TypeError: boom/);
  const p = fakeProc();
  p.exit = (code) => {
    p.code = code;
  };
  p.stderr = { write: () => true };
  installCrashGuard("t", p);
  p.emit("unhandledRejection", new RangeError("x"));
  assert.equal(p.code, 4);
  assert.deepEqual(p[SCRIPT_OUTCOME], { outcome: "tool-failed", failReason: "RangeError" });
});

const qa = (args) =>
  spawnSync(process.execPath, [QA_CLI, ...args], {
    windowsHide: true,
    env: spawnEnvForTests(),
    encoding: "utf8",
  });

test("jen-asset-qa CLI: failed QA exits 1 (verdict-no); a crash exits 4 (tool-failed)", () => {
  const dir = makeTempDir("pd-vo-qa-");
  const opaque = path.join(dir, "opaque.png");
  // RGB-only PNG under the default --expect alpha: a hard `no-alpha` finding, i.e. a judged no.
  writeFileSync(
    opaque,
    encodePng({ width: 2, height: 2, data: Buffer.alloc(16, 200), colorType: 2 }),
  );
  const no = qa(["--in", opaque]);
  assert.equal(no.status, 1, no.stderr);
  assert.match(no.stderr, /FAIL/);
  const outDir = path.join(dir, "json-is-a-dir");
  mkdirSync(outDir);
  const crash = qa(["--in", opaque, "--json", outDir]);
  assert.equal(crash.status, 4, crash.stderr);
  assert.match(crash.stderr, /TOOL-FAILED/);
});
