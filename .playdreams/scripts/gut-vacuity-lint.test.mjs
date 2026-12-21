import assert from "node:assert/strict";
import { test } from "node:test";
import { gutTestBlocks, gutVacuityVerdict } from "./gut-vacuity-lint.mjs";

const file = (content) => [{ path: "tests/foo_test.gd", content }];

// ── real bad fixtures (must FIRE) ──

const vacuousDiscovery = [
  "extends GutTest",
  "func test_every_scene_has_a_root() -> void:",
  '\tvar files := DirAccess.get_files_at("res://scenes")',
  "\tfor f in files:",
  "\t\tassert_true(f.ends_with(.tscn))",
].join("\n");

const unstrippedSourceText = [
  "extends GutTest",
  "func test_shader_never_reads_code() -> void:",
  '\tvar src := FileAccess.open("res://x.gd", FileAccess.READ).get_as_text()',
  "\tassert_false(src.contains(Shader_code_token))",
].join("\n");

// ── good fixtures (must PASS) ──

const guardedDiscovery = [
  "extends GutTest",
  "func test_every_scene_has_a_root() -> void:",
  '\tvar files := DirAccess.get_files_at("res://scenes")',
  "\tassert_gt(files.size(), 0, discovery_found_nothing)",
  "\tfor f in files:",
  "\t\tassert_true(f.ends_with(.tscn))",
].join("\n");

const strippedSourceText = [
  "extends GutTest",
  "func test_shader_never_reads_code() -> void:",
  '\tvar src := FileAccess.open("res://x.gd", FileAccess.READ).get_as_text()',
  "\tassert_source_absent(src, Shader_code_token)",
].join("\n");

test("fires on a discovered-set assertion with no non-empty precondition", () => {
  const v = gutVacuityVerdict(file(vacuousDiscovery));
  assert.equal(v.ok, false);
  assert.equal(v.violations[0].rule, "gut-vacuous-discovery");
  assert.equal(v.violations[0].line, 2);
});

test("passes once the non-empty assertion is added", () => {
  assert.equal(gutVacuityVerdict(file(guardedDiscovery)).ok, true);
});

test("fires on a source-text assertion that does not strip", () => {
  const v = gutVacuityVerdict(file(unstrippedSourceText));
  assert.equal(v.ok, false);
  assert.equal(v.violations[0].rule, "gut-source-text-unstripped");
});

test("passes when assert_source_absent (a stripping helper) is used", () => {
  assert.equal(gutVacuityVerdict(file(strippedSourceText)).ok, true);
});

test("a discovery mention only in a comment never fires", () => {
  const content = [
    "extends GutTest",
    "func test_math() -> void:",
    "\t# DirAccess.get_files could be used here but is not",
    "\tassert_eq(1 + 1, 2)",
  ].join("\n");
  assert.equal(gutVacuityVerdict(file(content)).ok, true);
});

test("gutTestBlocks isolates only test_ funcs with their start line", () => {
  const content = [
    "func before_each() -> void:",
    "\tpass",
    "func test_a() -> void:",
    "\tone()",
    "func test_b() -> void:",
    "\ttwo()",
  ].join("\n");
  const blocks = gutTestBlocks(content);
  assert.deepEqual(
    blocks.map((b) => [b.name, b.line]),
    [
      ["test_a", 3],
      ["test_b", 5],
    ],
  );
  assert.match(blocks[0].body, /one\(\)/);
  assert.doesNotMatch(blocks[0].body, /two\(\)/);
});
