// An unreadable .godot/global_script_class_cache.cfg reaches the RUNNERS as a verdict
// (import_unverifiable), never a thrown exception (Wave 3 terra review). Both runners share the path:
// run-capture probes the cache up front, run-smoke checks it after the warmup exits 0.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { runCapture } from "./run-capture.mjs";
import { runSmoke } from "./run-smoke.mjs";

function unreadableCacheProject() {
  const dir = makeTempDir("runner-cache-");
  writeFileSync(path.join(dir, "project.godot"), "config_version=5\n");
  writeFileSync(path.join(dir, "board.gd"), "extends Node\nclass_name Board\n");
  mkdirSync(path.join(dir, ".godot", "global_script_class_cache.cfg"), { recursive: true });
  return dir;
}

// A fake Godot that exits 0 at once, recording its argv.
function exitingSpawn(calls) {
  return (_bin, args) => {
    calls.push(args);
    const c = new EventEmitter();
    c.stdout = new EventEmitter();
    c.stderr = new EventEmitter();
    c.kill = () => true;
    setImmediate(() => c.emit("close", 0));
    return c;
  };
}

test("runCapture over an unreadable class cache resolves import_unverifiable, no capture", async () => {
  const calls = [];
  const r = await runCapture({
    godotBin: "godot",
    projectDir: unreadableCacheProject(),
    scene: "s.tscn",
    label: "x",
    spawnFn: exitingSpawn(calls),
  });
  assert.equal(r.status, "import_unverifiable");
  assert.equal(r.ok, false);
  assert.match(r.note, /global_script_class_cache\.cfg/);
  assert.ok(
    calls.every((a) => a.includes("--import")),
    "no capture ran over the unverified project",
  );
});

test("runSmoke over an unreadable class cache resolves import_unverifiable, no GUT run", async () => {
  const calls = [];
  const r = await runSmoke({
    godotBin: "godot",
    projectDir: unreadableCacheProject(),
    spawnFn: exitingSpawn(calls),
    existsFn: () => true,
  });
  assert.equal(r.status, "import_unverifiable");
  assert.equal(calls.length, 1, "only the warmup ran");
});
