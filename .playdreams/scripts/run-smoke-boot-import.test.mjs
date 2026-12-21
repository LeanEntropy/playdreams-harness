// Boot-only mode (no GUT) runs the shared import warmup first, exactly as run-capture does: only on
// a stale cache, and an incomplete pass resolves import_unverifiable (CLI exit 2) instead of booting
// a half-imported project. A fresh checkout has no .godot/, so Godot cannot resolve class_name.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { CLASS_CACHE_REL, importArgs } from "./lib/godot-import.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { bootOnlyArgs, runSmoke } from "./run-smoke.mjs";

function project({ warm }) {
  const dir = makeTempDir("smoke-boot-import-");
  writeFileSync(path.join(dir, "project.godot"), "config_version=5\n");
  writeFileSync(path.join(dir, "main.gd"), "extends Node\n");
  if (warm) mkdirSync(path.join(dir, ".godot"), { recursive: true });
  return dir;
}

// A fake Godot: the import pass exits `importCode` and, on success, writes .godot/ and the class
// cache like the real one (unless `writes` is false); any other launch exits 0. Records argv.
function fakeGodot(calls, importCode = 0, { writes = true } = {}) {
  return (_bin, args) => {
    calls.push(args);
    if (args.includes("--import") && importCode === 0 && writes) {
      const dir = args[args.indexOf("--path") + 1];
      mkdirSync(path.join(dir, ".godot"), { recursive: true });
      writeFileSync(path.join(dir, CLASS_CACHE_REL), "list=[]\n");
    }
    const c = new EventEmitter();
    c.stdout = new EventEmitter();
    c.stderr = new EventEmitter();
    c.kill = () => true;
    setImmediate(() => c.emit("close", args.includes("--import") ? importCode : 0));
    return c;
  };
}

const smoke = (projectDir, spawnFn) =>
  runSmoke({ godotBin: "godot", projectDir, existsFn: () => false, spawnFn });

test("boot-only on a fresh checkout (no .godot/) warms the import cache before booting", async () => {
  const calls = [];
  const dir = project({ warm: false });
  const r = await smoke(dir, fakeGodot(calls));
  assert.deepEqual(calls, [importArgs(dir), bootOnlyArgs(dir)]);
  assert.equal(r.status, "boot_only");
  assert.equal(r.ok, true);
});

test("boot-only on a warm cache skips the import pass", async () => {
  const calls = [];
  const dir = project({ warm: true });
  const r = await smoke(dir, fakeGodot(calls));
  assert.deepEqual(calls, [bootOnlyArgs(dir)]);
  assert.equal(r.status, "boot_only");
});

test("boot-only with a failed import resolves import_unverifiable and never boots", async () => {
  const calls = [];
  const dir = project({ warm: false });
  const r = await smoke(dir, fakeGodot(calls, 1));
  assert.equal(r.status, "import_unverifiable");
  assert.equal(r.ok, false);
  assert.deepEqual(calls, [importArgs(dir)], "no boot over an unverified project");
});

test("boot-only when the import exits 0 but writes nothing resolves import_unverifiable", async () => {
  const calls = [];
  const dir = project({ warm: false });
  const r = await smoke(dir, fakeGodot(calls, 0, { writes: false }));
  assert.equal(r.status, "import_unverifiable");
  assert.equal(r.ok, false);
  assert.match(r.note, /no \.godot\//);
  assert.deepEqual(calls, [importArgs(dir)], "no boot over an unimported project");
});
