// Did this import pass reach its end? A fake Godot writes its list of files, or does not.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { runGodotImport } from "./godot-import.mjs";
import { CRASH_NOTE, finishStamp, NO_LIST_NOTE } from "./import-finish.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const CRASH = 0xc0000005;
const LIST = ".godot/editor/filesystem_cache10";
const SIDECAR = '[remap]\npath="x"\n[deps]\ndest_files=["res://.godot/imported/a.ctex"]\n';

function put(dir, rel, body) {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), body);
}

/** An imported project; `old`: an earlier pass left its list of files. */
function project({ old = true, cached = true, files = {} } = {}) {
  const dir = makeTempDir("import-finish-");
  put(dir, "project.godot", "config_version=5\n");
  put(dir, "board.gd", "class_name Board\n");
  put(dir, ".godot/global_script_class_cache.cfg", cached ? 'list=[{\n"class": &"Board",\n}]' : "");
  put(dir, "a.png", "x");
  put(dir, "a.png.import", SIDECAR);
  put(dir, ".godot/imported/a.ctex", "x");
  if (old) {
    put(dir, LIST, "old");
    utimesSync(path.join(dir, LIST), 1000, 1000);
  }
  for (const [rel, body] of Object.entries(files)) put(dir, rel, body);
  return dir;
}

/** Runs the import; `passes`: per start, the exit `code` and whether the list is `written`. */
async function run(dir, ...passes) {
  let starts = 0;
  const spawnFn = () => {
    const { code = 0, written = true, signal = null } = passes[starts++] ?? {};
    if (written) put(dir, LIST, "new list");
    const c = new EventEmitter();
    c.stdout = new EventEmitter();
    c.stderr = new EventEmitter();
    c.kill = () => true;
    setImmediate(() => c.emit("close", code, signal));
    return c;
  };
  const r = await runGodotImport({ godotBin: "godot", projectDir: dir, spawnFn });
  return { ...r, starts };
}

test("exit 0 and the list written: complete, one pass, no warning", async () => {
  const r = await run(project(), {});
  assert.deepEqual([r.ok, r.starts, r.warnings], [true, 1, undefined]);
});

test("exit 0 without the list runs once more, and then decides", async () => {
  const second = await run(project(), { written: false }, {});
  assert.deepEqual([second.ok, second.starts], [true, 2]);
  const never = await run(project(), { written: false }, { written: false });
  assert.deepEqual([never.ok, never.status, never.starts], [false, "incomplete", 2]);
  assert.match(never.reason, /did not write its list of files/);
});

test("a crash after the list is written only warns", async () => {
  for (const pass of [
    { code: CRASH },
    { code: CRASH - 2 ** 32 },
    { code: null, signal: "SIGSEGV" },
  ]) {
    const r = await run(project(), pass);
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual(r.warnings, [CRASH_NOTE]);
  }
});

test("a crash before that, or with something missing, is not a finished import", async () => {
  const filled = await run(project(), { code: CRASH, written: false });
  assert.equal(filled.status, "incomplete", "a cache that an earlier pass filled proves nothing");
  const noList = await run(project({ old: false }), { code: CRASH, written: false });
  assert.equal(noList.status, "incomplete");
  const noClass = await run(project({ cached: false }), { code: CRASH });
  assert.deepEqual(noClass.missing, ["Board"]);
  const files = { "b.png": "x", "b.png.import": SIDECAR.replace("a.ctex", "b.ctex") };
  const lost = await run(project({ files }), { code: CRASH });
  assert.match(lost.reason, /crashed during the import.*b\.png/);
});

test("any other exit code stays incomplete, list or no list", async () => {
  const r = await run(project(), { code: 1 });
  assert.deepEqual([r.ok, r.status, r.exitCode, r.starts], [false, "incomplete", 1, 1]);
});

test("an asset Godot could not import, and a Godot that writes no list, only warn", async () => {
  const files = { "c.png": "x", "c.png.import": '[remap]\nimporter="texture"\nvalid=false\n' };
  const r = await run(project({ files }), {});
  assert.match(r.warnings.join("\n"), /1 asset\(s\) could not be imported by Godot: c\.png/);
  const none = await run(project({ old: false }), { written: false });
  assert.deepEqual([none.ok, none.warnings, none.starts], [true, [NO_LIST_NOTE], 1]);
});

test("finishStamp follows any version of the list and is null without one", () => {
  const dir = project({ old: false });
  assert.equal(finishStamp(dir), null);
  put(dir, ".godot/editor/filesystem_cache11", "x");
  assert.match(finishStamp(dir), /^filesystem_cache11 /);
});
