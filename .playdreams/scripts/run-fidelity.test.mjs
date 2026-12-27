import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  CONTRACT_ONLY_ENGINES,
  DEFAULT_TIMEOUT_MS,
  decideRun,
  godotProbeArgs,
  parseArgs,
  probeSpecError,
} from "./run-fidelity.mjs";
import { EXIT } from "./verdict.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(HERE, "run-fidelity.mjs");

const INVARIANTS = [
  {
    id: "shot-flies-direct",
    statement: "the shot flies direct",
    measure: "shot.peak_rise",
    predicate: { max: 0.25 },
  },
];

// ── the pure decision surface (no engine on the box required) ────────────────

test("a clean run with a satisfied invariant passes", () => {
  const d = decideRun({
    run: { ok: true, status: "ran", output: "boot\n[FIDELITY] name=shot.peak_rise value=0.05\n" },
    invariants: INVARIANTS,
  });
  assert.equal(d.verdict.status, "pass");
  assert.equal(d.evaluation.asserted, 1);
});

// FIRES: without the error-scan branch, a play-through that threw a SCRIPT ERROR half-way still
// emitted its earlier measurements, and those measurements would have been graded as if the run
// were sound. Measurements from an errored run are not evidence about behaviour.
test("a runtime error during the play-through FAILS the run and the measurements are not graded", () => {
  const d = decideRun({
    run: {
      ok: true,
      status: "ran",
      output: [
        "[FIDELITY] name=shot.peak_rise value=0.05",
        "SCRIPT ERROR: Invalid access to property 'depth' on a base object of type 'Nil'",
      ].join("\n"),
    },
    invariants: INVARIANTS,
  });
  assert.equal(d.verdict.status, "fail");
  assert.equal(d.evaluation, null, "an errored run is never evaluated");
  assert.match(d.verdict.reason, /logged 1 runtime error/);
});

test("a warning is not a runtime error", () => {
  const d = decideRun({
    run: {
      ok: true,
      status: "ran",
      output: "USER WARNING: slow\n[FIDELITY] name=shot.peak_rise value=0.05",
    },
    invariants: INVARIANTS,
  });
  assert.equal(d.verdict.status, "pass");
});

// FIRES: "no Godot on this box" and "the probe ran and produced nothing" have opposite remedies.
// Collapsing them into one code is how a missing toolchain reads as a broken game (or vice versa).
test("a missing engine binary or a time limit is unverifiable; a probe that crashed is a fail", () => {
  const missing = decideRun({
    run: { ok: false, status: "godot_missing" },
    invariants: INVARIANTS,
  });
  assert.equal(missing.verdict.status, "unverifiable");
  assert.equal(missing.verdict.of, 1);
  const timeout = decideRun({ run: { ok: false, status: "timeout" }, invariants: INVARIANTS });
  assert.equal(timeout.verdict.status, "unverifiable");
  assert.match(timeout.verdict.reason, /did not finish in time/);
  const crashed = decideRun({ run: { ok: false, status: "crashed" }, invariants: INVARIANTS });
  assert.equal(crashed.verdict.status, "fail");
});

test("godotProbeArgs builds a scene run and a script run, and carries extra args", () => {
  assert.deepEqual(godotProbeArgs("/p", { scene: "res://a.tscn" }), [
    "--headless",
    "--path",
    "/p",
    "res://a.tscn",
  ]);
  assert.deepEqual(godotProbeArgs("/p", { script: "res://a.gd", args: ["--levels=3"] }), [
    "--headless",
    "--path",
    "/p",
    "--script",
    "res://a.gd",
    "--levels=3",
  ]);
});

test("a probe spec naming neither or both is refused", () => {
  assert.match(probeSpecError({}), /neither/);
  assert.match(probeSpecError({ scene: "a", script: "b" }), /both/);
  assert.match(probeSpecError({ scene: "a", args: "nope" }), /must be an array/);
  assert.equal(probeSpecError({ scene: "a" }), null);
});

test("parseArgs takes the project positionally and the rest by flag", () => {
  assert.deepEqual(parseArgs(["/p", "--engine", "unity", "--out", "/o.json"]), {
    projectDir: "/p",
    engine: "unity",
    declaration: null,
    outPath: "/o.json",
  });
  assert.ok(DEFAULT_TIMEOUT_MS > 0);
});

// ── the CLI, end to end, over a real temp project ────────────────────────────

function project(decl) {
  const dir = makeTempDir("fidelity-");
  mkdirSync(join(dir, ".playdreams"), { recursive: true });
  writeFileSync(join(dir, ".playdreams", "config.json"), JSON.stringify({ engine: "godot" }));
  if (decl !== undefined) {
    mkdirSync(join(dir, ".playdreams", "var", "fidelity"), { recursive: true });
    writeFileSync(
      join(dir, ".playdreams", "var", "fidelity", "invariants.json"),
      typeof decl === "string" ? decl : JSON.stringify(decl),
    );
  }
  return dir;
}

function runCli(args) {
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args], {
      windowsHide: true,
      encoding: "utf8",
    });
    return { code: 0, out: stdout };
  } catch (e) {
    return { code: e.status, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

// FIRES: a project that has declared nothing is the ordinary state, and the tempting shape is an
// early `return ok` — which reports the same colour as a project whose invariants all held.
test("CLI: a project with NO declaration exits unverifiable (2), never 0", () => {
  const dir = project(undefined);
  try {
    const r = runCli([dir]);
    assert.equal(r.code, EXIT.unverifiable);
    assert.match(r.out, /\[\?\] UNVERIFIABLE/);
    assert.match(r.out, /nothing about how this game PLAYS is asserted/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI: a declaration with zero invariants is unverifiable with a denominator of 0", () => {
  const dir = project({ schemaVersion: 1, invariants: [] });
  try {
    const r = runCli([dir]);
    assert.equal(r.code, EXIT.unverifiable);
    assert.match(r.out, /0 of 0 invariant\(s\) asserted/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI: an invalid declaration FAILS — a file the harness cannot read is not zero invariants", () => {
  const dir = project({
    schemaVersion: 1,
    invariants: [{ id: "a", statement: "s", measure: "m", predicate: {} }],
  });
  try {
    const r = runCli([dir]);
    assert.equal(r.code, EXIT.fail);
    assert.match(r.out, /asserts nothing/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI: unreadable JSON fails loudly", () => {
  const dir = project("{ not json");
  try {
    const r = runCli([dir]);
    assert.equal(r.code, EXIT.fail);
    assert.match(r.out, /not valid JSON/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// FIRES: an explicitly NAMED declaration that is not there is a caller error with a different
// remedy from "this project has declared nothing" — produce it, or stop naming it.
test("CLI: an explicitly named declaration that is missing is `absent` (3), not unverifiable", () => {
  const dir = project(undefined);
  try {
    const r = runCli([dir, "--declaration", join(dir, "nope.json")]);
    assert.equal(r.code, EXIT.absent);
    assert.match(r.out, /\[-\] ABSENT/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// FIRES: an engine with no launcher must be told apart from a passing run. Silence here would be a
// Unity project reporting green over a gate that never executed.
test("CLI: a contract-only engine is unverifiable and NAMES the missing launcher", () => {
  const dir = project({
    schemaVersion: 1,
    probe: { unity: { scene: "Assets/Fidelity.unity" } },
    invariants: INVARIANTS,
  });
  try {
    const r = runCli([dir, "--engine", "unity"]);
    assert.equal(r.code, EXIT.unverifiable);
    assert.match(r.out, /Unity launcher is not implemented/);
    assert.match(r.out, /0 of 1 invariant\(s\) asserted/);
    assert.ok(CONTRACT_ONLY_ENGINES.web.includes("Playwright"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI: invariants declared with no launchable probe block are unverifiable, not passed", () => {
  const dir = project({ schemaVersion: 1, invariants: INVARIANTS });
  try {
    const r = runCli([dir, "--out", join(dir, "out.json")]);
    assert.equal(r.code, EXIT.unverifiable);
    assert.match(r.out, /no `probe\.godot` block/);
    const rec = JSON.parse(readFileSync(join(dir, "out.json"), "utf8"));
    assert.equal(rec.verdict.status, "unverifiable");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
