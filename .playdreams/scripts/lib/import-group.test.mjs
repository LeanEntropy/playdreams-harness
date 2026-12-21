// Files that must move together: a new importer is held back when the dependency it imports from
// stays at the project's version and does not provide what the new importer needs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { exportNames, heldGroupLines, holdIncompatible, relativeImports } from "./import-group.mjs";

test("relativeImports: named, default, namespace, side-effect and re-exports; bare specs ignored", () => {
  const src = [
    'import { a, b as c } from "./x.js";',
    'import d, { e } from "../y.mjs";',
    'import * as ns from "./z.js";',
    'import "./side.js";',
    'export { f } from "./w.js";',
    'import { readFileSync } from "node:fs";',
    '// import { ghost } from "./commented.js";',
    'export async function mount() { await import("./lazy.js"); }',
  ].join("\n");
  assert.deepEqual(relativeImports(src), [
    { spec: "./x.js", names: ["a", "b"] },
    { spec: "../y.mjs", names: ["e", "default"] },
    { spec: "./z.js", names: null },
    { spec: "./w.js", names: ["f"] },
    { spec: "./side.js", names: null },
  ]);
});

test("exportNames: declarations, lists, default, star", () => {
  const { names, star } = exportNames(
    [
      "export function a() {}",
      "export async function b() {}",
      "export const c = 1, z = 2;",
      "const d = 1; export { d, d as e };",
      "export default {};",
      'export * as ns from "./n.js";',
    ].join("\n"),
  );
  for (const n of ["a", "b", "c", "d", "e", "default", "ns"]) assert.ok(names.has(n), n);
  assert.equal(star, false);
  assert.equal(exportNames('export * from "./all.js";').star, true);
});

const GALLERY = 'import { mountProjectAssets } from "./project-assets.js";\nexport const g = 1;\n';
const NEW_DEP = "export async function mountProjectAssets() {}\n";
const OLD_DEP = "export function provideAssets() {}\n";

test("a new importer is held when its kept dependency lacks the imported name", () => {
  const disk = new Map([
    ["a/project-assets.js", OLD_DEP],
    ["a/gallery.js", "export const g = 0;\n"],
  ]);
  const held = holdIncompatible({
    proposals: new Map([["a/gallery.js", GALLERY]]),
    current: (r) => disk.get(r) ?? null,
    heldBack: new Set(["a/project-assets.js"]),
  });
  assert.deepEqual([...held.keys()], ["a/gallery.js"]);
  assert.deepEqual(held.get("a/gallery.js").dependsOn, ["a/project-assets.js"]);
  assert.match(held.get("a/gallery.js").missing[0], /mountProjectAssets/);
  assert.match(heldGroupLines(held)[0], /HELD BACK.*a\/gallery\.js.*harness-new/);
});

test("compatible kept dependency, or a dependency not held back, holds nothing", () => {
  const proposals = new Map([["a/gallery.js", GALLERY]]);
  assert.equal(
    holdIncompatible({
      proposals,
      current: () => NEW_DEP,
      heldBack: new Set(["a/project-assets.js"]),
    }).size,
    0,
  );
  assert.equal(
    holdIncompatible({ proposals, current: () => OLD_DEP, heldBack: new Set() }).size,
    0,
  );
});

test("holding is transitive: a new file held back breaks its own importers", () => {
  const proposals = new Map([
    ["a/gallery.js", GALLERY],
    ["a/shell.js", 'import { g } from "./gallery.js";\n'],
    ["a/other.js", 'import { h } from "./unrelated.js";\n'],
  ]);
  const disk = new Map([["a/project-assets.js", OLD_DEP]]);
  const held = holdIncompatible({
    proposals,
    current: (r) => disk.get(r) ?? null,
    heldBack: new Set(["a/project-assets.js"]),
  });
  assert.deepEqual([...held.keys()].sort(), ["a/gallery.js", "a/shell.js"]);
});
