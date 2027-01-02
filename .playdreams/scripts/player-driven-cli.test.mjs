import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";

// The engine-switched CLI, exercised through the real entry point (player-driven.mjs delegates to
// player-driven-cli.mjs). These pin the exit-code contract: an unknown engine and Unity `--run` are
// UNVERIFIABLE (exit 2), never a silent pass or a hard fail.
const CLI = join(import.meta.dirname, "player-driven.mjs");
const run = (args) =>
  spawnSync(process.execPath, [CLI, ...args], { windowsHide: true, encoding: "utf8" });

test("an unknown engine is UNVERIFIABLE (exit 2), not defaulted", () => {
  const dir = makeTempDir("pd-cli-");
  const r = run(["--engine", "unreal", "--project", dir, "--json"]);
  assert.equal(r.status, 2, r.stderr + r.stdout);
  assert.match(r.stdout + r.stderr, /unknown engine/i);
});

test("Unity --run is UNVERIFIABLE (exit 2) with the unity-capture remedy — no Godot scene runner here", () => {
  const dir = makeTempDir("pd-cli-");
  const r = run(["--engine", "unity", "--project", dir, "--run", "--json"]);
  assert.equal(r.status, 2, r.stderr + r.stdout);
  assert.match(r.stdout + r.stderr, /unity-capture/);
});

test("no behavioural check on a clean Unity project is NOT a pass (static alone cannot clear a build)", () => {
  const dir = makeTempDir("pd-cli-");
  const r = run(["--engine", "unity", "--project", dir, "--json"]);
  assert.equal(r.status, 1, r.stderr + r.stdout);
  const out = JSON.parse(r.stdout);
  assert.equal(out.static.ok, true);
  assert.equal(out.behavioural.verdict, "not-run");
  assert.equal(out.ok, false);
});
