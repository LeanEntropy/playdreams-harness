// The shared Godot import warmup (B07: I275, I022, I243, I317, I332, I033).
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { expectPaths, importProject } from "../godot-import.mjs";
import {
  DEFAULT_IMPORT_TIMEOUT_MS,
  declaredClassNames,
  importArgs,
  importCacheStatus,
  importFailure,
  projectFiles,
  runGodotImport,
  warmupIfStale,
} from "./godot-import.mjs";
import { importSidecars, unexpectedImports } from "./import-sidecar.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const cacheCfg = (names) =>
  `list=[${names
    .map((n) => `{\n"base": &"Node",\n"class": &"${n}",\n"path": "res://${n}.gd"\n}`)
    .join(", ")}]\n`;

// A fixture project: project.godot, scripts declaring `classes`, a cache registering `cached`.
function fixture({ classes = [], cached = [], godotDir = true, files = {} } = {}) {
  const dir = makeTempDir("godot-import-");
  writeFileSync(path.join(dir, "project.godot"), "config_version=5\n");
  mkdirSync(path.join(dir, "scripts"), { recursive: true });
  for (const c of classes)
    writeFileSync(path.join(dir, "scripts", `${c}.gd`), `extends Node\nclass_name ${c}\n`);
  if (godotDir) {
    mkdirSync(path.join(dir, ".godot"), { recursive: true });
    writeFileSync(path.join(dir, ".godot", "global_script_class_cache.cfg"), cacheCfg(cached));
  }
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}

// A fake Godot child: closes with `code` after `ms`, or hangs until killed when ms is null.
function child({ code = 0, ms = 0 } = {}) {
  const c = new EventEmitter();
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.killed = false;
  c.kill = () => {
    c.killed = true;
    setImmediate(() => c.emit("close", null));
    return true;
  };
  if (ms !== null) setTimeout(() => c.emit("close", code), ms);
  return c;
}

test("a fixture class_name missing from the fixture cache is stale:true, naming it", () => {
  const dir = fixture({ classes: ["Board", "Tile"], cached: ["Board"] });
  const st = importCacheStatus(dir);
  assert.equal(st.stale, true);
  assert.deepEqual(st.missing, ["Tile"]);
  assert.equal(st.declared, 2);
});

test("every class_name registered and every asset imported is stale:false", () => {
  const dir = fixture({
    classes: ["Board"],
    cached: ["Board"],
    files: { "art/a.png": "x", "art/a.png.import": "x" },
  });
  assert.equal(importCacheStatus(dir).stale, false);
});

test("an asset with no .import sidecar, or no .godot dir at all, is stale", () => {
  assert.deepEqual(importCacheStatus(fixture({ files: { "art/b.png": "x" } })).unimported, [
    "art/b.png",
  ]);
  assert.equal(importCacheStatus(fixture({ godotDir: false })).stale, true);
});

test("a directory without project.godot is not a project and never stale", () => {
  const st = importCacheStatus(makeTempDir("godot-import-none-"));
  assert.equal(st.project, false);
  assert.equal(st.stale, false);
});

test("the scan follows Godot's rules: hidden dirs and .gdignore dirs are skipped", () => {
  const dir = fixture({
    files: { "ignored/.gdignore": "", "ignored/x.gd": "class_name Hidden\n", "a/b.gd": "" },
  });
  assert.deepEqual(projectFiles(dir), ["a/b.gd", "project.godot"]);
});

test("declaredClassNames reads annotated and plain class_name lines, not comments", () => {
  assert.deepEqual(
    declaredClassNames("@tool class_name A\n# class_name B\nclass_name C extends Node"),
    ["A", "C"],
  );
});

test("the import timeout is its own budget (the total limit), independent of any run timeout", async () => {
  assert.ok(DEFAULT_IMPORT_TIMEOUT_MS >= 60 * 60_000, "a big project imports for a long time");
  // A pass that takes 80 ms completes under a 1 s import budget, whatever a run budget would be.
  const ok = await runGodotImport({
    godotBin: "godot",
    projectDir: "/p",
    timeoutMs: 1000,
    spawnFn: () => child({ ms: 80 }),
    statusFn: () => ({ missing: [], declared: 0 }),
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.timeoutMs, 1000);
  const hung = child({ ms: null });
  const r = await runGodotImport({
    godotBin: "godot",
    projectDir: "/p",
    timeoutMs: 30,
    spawnFn: () => hung,
    statusFn: () => ({ missing: [] }),
  });
  assert.equal(r.status, "timeout");
  assert.equal(r.verdict, "unverifiable");
  assert.equal(hung.killed, true, "a hung import is killed");
});

test("a non-zero import exit is unverifiable", async () => {
  const r = await runGodotImport({
    godotBin: "godot",
    projectDir: "/p",
    spawnFn: () => child({ code: 3 }),
    statusFn: () => ({ missing: [] }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.verdict, "unverifiable");
  assert.equal(r.exitCode, 3);
  assert.equal(importFailure(r).status, "import_unverifiable");
});

test("exit 0 with a class_name still unregistered is unverifiable (incomplete import)", async () => {
  const dir = fixture({ classes: ["Board", "Tile"], cached: ["Board"] });
  const r = await runGodotImport({ godotBin: "godot", projectDir: dir, spawnFn: () => child() });
  assert.equal(r.status, "incomplete");
  assert.deepEqual(r.missing, ["Tile"]);
});

test("exit 0 with every class_name registered is complete; argv is the headless import", async () => {
  const dir = fixture({ classes: ["Board"], cached: ["Board"] });
  let argv;
  const r = await runGodotImport({
    godotBin: "godot",
    projectDir: dir,
    spawnFn: (_b, a) => {
      argv = a;
      return child();
    },
  });
  assert.equal(r.ok, true);
  assert.equal(r.declared, 1);
  assert.deepEqual(argv, importArgs(dir));
});

test("a spawn that throws is godot_missing, and the runner keeps that status", async () => {
  const r = await runGodotImport({
    godotBin: "nope",
    projectDir: "/p",
    spawnFn: () => {
      throw new Error("ENOENT");
    },
  });
  assert.equal(r.status, "godot_missing");
  assert.equal(importFailure(r).status, "godot_missing");
});

test("warmupIfStale spawns nothing on a warm cache and runs the pass on a stale one", async () => {
  let spawns = 0;
  const spawnFn = () => {
    spawns++;
    return child();
  };
  const warm = await warmupIfStale({
    projectDir: "/p",
    spawnFn,
    statusFn: () => ({ stale: false }),
  });
  assert.equal(warm, null);
  assert.equal(spawns, 0);
  const stale = await warmupIfStale({
    projectDir: "/p",
    spawnFn,
    statusFn: () => ({ stale: true, missing: [] }),
  });
  assert.equal(stale, null, "a completed pass lets the run proceed");
  assert.equal(spawns, 1);
});

test("unexpectedImports reports new sidecars outside the --expect paths only", () => {
  const before = ["art/old.png.import"];
  const after = ["art/old.png.import", "art/new.png.import", "fx/spark.png.import", "x.svg.import"];
  assert.deepEqual(unexpectedImports(before, after, ["res://art/"]), [
    "fx/spark.png.import",
    "x.svg.import",
  ]);
  assert.deepEqual(unexpectedImports(before, after, ["art", "fx/spark.png", "x.svg"]), []);
  assert.deepEqual(importSidecars(["a.png", "a.png.import"]), ["a.png.import"]);
});

// The sanctioned CLI (I020/I033): repeatable --expect, and new sidecars diffed around the pass.
test("godot-import CLI: --expect is repeatable; new .import files outside it are reported", async () => {
  assert.deepEqual(
    expectPaths(["d", "--expect", "art", "--expect=fx/a.png", "--timeout-ms", "5"]),
    ["art", "fx/a.png"],
  );
  let listed = 0;
  const r = await importProject({
    godotBin: "godot",
    projectDir: "/p",
    expect: ["art"],
    timeoutMs: 1234,
    runFn: async (o) => ({ ok: true, status: "complete", timeoutMs: o.timeoutMs }),
    listFn: () =>
      listed++ === 0 ? ["old.png.import"] : ["old.png.import", "art/n.png.import", "z.ogg.import"],
  });
  assert.equal(r.ok, true);
  assert.equal(r.timeoutMs, 1234, "the CLI's --timeout-ms is the import's own budget");
  assert.deepEqual(r.newImports, ["art/n.png.import", "z.ogg.import"]);
  assert.deepEqual(r.unexpectedImports, ["z.ogg.import"]);
});

test("a zero-exit import that leaves no .godot/ is incomplete (unverifiable), never complete", async () => {
  const dir = fixture({ godotDir: false });
  const r = await runGodotImport({ godotBin: "godot", projectDir: dir, spawnFn: () => child() });
  assert.equal(r.ok, false);
  assert.equal(r.verdict, "unverifiable");
  assert.match(r.reason, /no \.godot\//);
  assert.equal(importFailure(r).status, "import_unverifiable");
});

test("assets still without a .import sidecar after a clean import only warn", async () => {
  const dir = fixture({ files: { "art/hero.png": "x", "art/mesh.fbx": "x" } });
  const r = await runGodotImport({ godotBin: "godot", projectDir: dir, spawnFn: () => child() });
  assert.equal(r.ok, true);
  assert.deepEqual(r.unimported, ["art/hero.png", "art/mesh.fbx"]);
  assert.match(r.warnings[0], /2 asset\(s\) still have no \.import sidecar/);
});
