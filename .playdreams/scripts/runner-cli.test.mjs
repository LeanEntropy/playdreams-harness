// The runner argv guard (I195): `--help` and an unknown flag must be handled BEFORE any spawn —
// each runner used to read them as a positional (a project dir, a test path) and launch Godot.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { guardRunnerCli, parseRunnerArgs } from "./lib/runner-cli.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const RUNNERS = [
  "run-smoke.mjs",
  "run-capture.mjs",
  "run-perf.mjs",
  "run-fidelity.mjs",
  "conformance-run.mjs",
  "godot-import.mjs",
];

// A fake Godot that leaves a marker file when launched (platform branch: .cmd vs sh script).
function fakeGodot() {
  const dir = makeTempDir("runner-cli-");
  const marker = path.join(dir, "godot-was-spawned");
  const bin =
    process.platform === "win32" ? path.join(dir, "godot.cmd") : path.join(dir, "godot.sh");
  if (process.platform === "win32") writeFileSync(bin, `@echo off\r\necho x > "${marker}"\r\n`);
  else {
    writeFileSync(bin, `#!/bin/sh\necho x > "${marker}"\n`);
    chmodSync(bin, 0o755);
  }
  return { bin, marker, dir };
}

function runCli(script, args, godotBin, cwd) {
  try {
    const stdout = execFileSync(process.execPath, [path.join(here, script), ...args], {
      windowsHide: true,
      cwd,
      env: { ...spawnEnvForTests(), GODOT_BIN: godotBin },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30000,
    });
    return { code: 0, stdout, stderr: "" };
  } catch (e) {
    return { code: e.status, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? "") };
  }
}

for (const script of RUNNERS) {
  test(`${script} --help prints usage and exits 0 without spawning Godot`, () => {
    const f = fakeGodot();
    const r = runCli(script, ["--help"], f.bin, f.dir);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /usage/i);
    assert.equal(existsSync(f.marker), false, "Godot must not be spawned on --help");
  });

  test(`${script} --bogus exits 1, names the flag, and never spawns Godot`, () => {
    const f = fakeGodot();
    const r = runCli(script, ["--bogus"], f.bin, f.dir);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /--bogus/);
    assert.equal(existsSync(f.marker), false, "Godot must not be spawned on an unknown flag");
  });
}

test("run-perf.mjs --scene with a non-res:// .tscn/.scn exits 1 and never spawns Godot (B29)", () => {
  for (const bad of ["scenes/shop.tscn", "res://scripts/shop.gd"]) {
    const f = fakeGodot();
    const r = runCli("run-perf.mjs", [f.dir, "--scene", bad], f.bin, f.dir);
    assert.equal(r.code, 1, r.stderr);
    assert.match(r.stderr, /--scene/);
    assert.equal(existsSync(f.marker), false, "Godot must not be spawned on a bad --scene");
  }
});

test("parseRunnerArgs: a `checks` validator rejects a bad value flag", () => {
  const spec = { values: ["scene"], checks: { scene: (v) => (v.endsWith(".tscn") ? null : "no") } };
  assert.equal(parseRunnerArgs(["--scene", "res://a.tscn"], spec).error, null);
  assert.equal(parseRunnerArgs(["--scene=res://a.gd"], spec).error, "no");
  assert.equal(parseRunnerArgs([], spec).error, null, "an absent flag is not checked");
});

test("parseRunnerArgs: value flags consume their value, positionals survive", () => {
  const p = parseRunnerArgs(["res://t.gd", "--timeout-ms", "5000", "--record-tests"], {
    booleans: ["record-tests"],
    timeout: true,
  });
  assert.equal(p.error, null);
  assert.deepEqual(p.positional, ["res://t.gd"]);
  assert.equal(p.timeoutMs, 5000);
  assert.equal(p.flags["record-tests"], true);
});

test("parseRunnerArgs: --timeout-ms rejects a non-positive or missing value", () => {
  assert.match(parseRunnerArgs(["--timeout-ms", "0"], { timeout: true }).error, /positive/);
  assert.match(parseRunnerArgs(["--timeout-ms"], { timeout: true }).error, /needs a value/);
  assert.match(parseRunnerArgs(["--timeout-ms", "5"], {}).error, /unknown flag/);
});

test("parseRunnerArgs: everything after the rest flag is forwarded unchecked", () => {
  const p = parseRunnerArgs(["s.tscn", "lbl", "--game-arg", "--fullscreen", "-x"], {
    rest: "game-arg",
  });
  assert.equal(p.error, null);
  assert.deepEqual(p.rest, ["--fullscreen", "-x"]);
});

test("guardRunnerCli: -h exits 0 on stdout, unknown flag exits 1 on stderr", () => {
  const calls = [];
  const io = {
    log: (s) => calls.push(["log", s]),
    error: (s) => calls.push(["error", s]),
    exit: (c) => calls.push(["exit", c]),
  };
  guardRunnerCli(["-h"], { usage: "usage: x" }, io);
  guardRunnerCli(["--nope"], { usage: "usage: x" }, io);
  assert.deepEqual(calls[0], ["log", "usage: x"]);
  assert.deepEqual(calls[1], ["exit", 0]);
  assert.equal(calls[2][0], "error");
  assert.match(calls[2][1], /--nope/);
  assert.deepEqual(calls[3], ["exit", 1]);
});

test("parseRunnerArgs: a scalar value flag never swallows a following flag (terra W5 #2)", () => {
  const spec = { values: ["width", "height", "offset"], timeout: true };
  const p = parseRunnerArgs(["--width", "--typo", "--height", "720"], spec);
  assert.match(p.error, /flag --width needs a value/);
  assert.match(parseRunnerArgs(["--timeout-ms", "--x"], spec).error, /--timeout-ms needs a value/);
  assert.match(parseRunnerArgs(["--width", "--"], spec).error, /--width needs a value/);
  // a negative number is a value, not a flag
  const neg = parseRunnerArgs(["--offset", "-5"], spec);
  assert.equal(neg.error, null);
  assert.equal(neg.flags.offset, "-5");
  // the explicit `=` form is the caller's own spelling and stays verbatim
  assert.equal(parseRunnerArgs(["--width=--x"], spec).flags.width, "--x");
});

test("parseRunnerArgs: allowEmpty lets a multi flag carry an empty value (terra W5 #6)", () => {
  const spec = { multi: ["game-arg", "user-arg"], allowEmpty: ["user-arg"] };
  const p = parseRunnerArgs(["--user-arg", "", "--user-arg=", "--user-arg", "x"], spec);
  assert.equal(p.error, null);
  assert.deepEqual(p.flags["user-arg"], ["", "", "x"]);
  assert.match(parseRunnerArgs(["--game-arg", ""], spec).error, /--game-arg needs a value/);
  assert.match(parseRunnerArgs(["--user-arg"], spec).error, /--user-arg needs a value/);
});
