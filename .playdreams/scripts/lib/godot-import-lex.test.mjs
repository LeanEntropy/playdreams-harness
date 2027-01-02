// class_name discovery reads CODE, not text (Wave 3 terra review): a `class_name` inside a string or
// comment is not a declaration, and a BOM or CRLF never hides a real one. Plus: an unreadable class
// cache is an explicit status, never a throw.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { declaredClassNames, importCacheStatus, runGodotImport } from "./godot-import.mjs";
import { makeTempDir } from "./test-tmp.mjs";

test("class_name at line start inside a triple-quoted string is not a declaration", () => {
  const dq = 'extends Node\nvar doc = """\nclass_name Fake\n"""\n';
  const sq = "extends Node\nvar doc = '''\nclass_name Fake2\n'''\nclass_name Real\n";
  assert.deepEqual(declaredClassNames(dq), []);
  assert.deepEqual(declaredClassNames(sq), ["Real"]);
});

test("a UTF-8 BOM before a first-line class_name still declares it", () => {
  assert.deepEqual(declaredClassNames("﻿class_name Board\nextends Node\n"), ["Board"]);
});

test("CRLF sources declare their class, and a CRLF multi-line string still hides one", () => {
  assert.deepEqual(declaredClassNames("extends Node\r\nclass_name Tile\r\n"), ["Tile"]);
  assert.deepEqual(declaredClassNames('var s = """\r\nclass_name Fake\r\n"""\r\n'), []);
});

test("class_name after @tool / extends lines, and behind an inline @tool, is found", () => {
  assert.deepEqual(declaredClassNames("@tool\nextends Node2D\nclass_name Hero\n"), ["Hero"]);
  assert.deepEqual(declaredClassNames("@tool class_name Hero2\n"), ["Hero2"]);
  assert.deepEqual(declaredClassNames("extends Node class_name Nope\n"), []);
});

test("a # inside a string is not a comment, and a commented class_name is not a declaration", () => {
  const src = 'var tag = "#not a comment"\n# class_name Ghost\nclass_name Real\nvar s = "a\\"b"\n';
  assert.deepEqual(declaredClassNames(src), ["Real"]);
  assert.deepEqual(declaredClassNames("var a = '#'\nclass_name A\n"), ["A"]);
  // The '#' in a string must not start a comment that eats the """ opener after it.
  assert.deepEqual(declaredClassNames('var a = "#"; var d = """\nclass_name Fake\n"""\n'), []);
});

// A project whose class cache path exists but cannot be read (a directory: EISDIR everywhere).
function unreadableCacheProject() {
  const dir = makeTempDir("godot-import-cache-");
  writeFileSync(path.join(dir, "project.godot"), "config_version=5\n");
  writeFileSync(path.join(dir, "board.gd"), "extends Node\nclass_name Board\n");
  mkdirSync(path.join(dir, ".godot", "global_script_class_cache.cfg"), { recursive: true });
  return dir;
}

test("an unreadable class cache is an explicit stale status, never a throw", () => {
  const st = importCacheStatus(unreadableCacheProject());
  assert.equal(st.stale, true);
  assert.match(st.cacheUnreadable, /global_script_class_cache\.cfg/);
});

test("an import that exits 0 over an unreadable class cache is unverifiable, never complete", async () => {
  const dir = unreadableCacheProject();
  const spawnFn = () => {
    const c = new EventEmitter();
    c.stdout = new EventEmitter();
    c.stderr = new EventEmitter();
    c.kill = () => true;
    setImmediate(() => c.emit("close", 0));
    return c;
  };
  const r = await runGodotImport({ godotBin: "godot", projectDir: dir, spawnFn });
  assert.equal(r.ok, false);
  assert.equal(r.verdict, "unverifiable");
  assert.equal(r.status, "cache_unreadable");
});
