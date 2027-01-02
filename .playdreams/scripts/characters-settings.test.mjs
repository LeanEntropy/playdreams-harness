import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import * as segment from "../studio-plugins/characters/client/segment.js";
import {
  DEFAULT_AUTO_PARTS_PALETTE,
  readCharacterSettings,
  writeCharacterSettings,
} from "./characters-settings.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const file = (root) => join(root, ".playdreams", "var", "characters", "settings.json");
function repo(t) {
  const root = makeTempDir("char-settings-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("the default auto-parts palette is the package's seg-1 palette as data", () => {
  assert.deepEqual(DEFAULT_AUTO_PARTS_PALETTE, segment.DEFAULT_PARTS_PALETTE);
  assert.equal(DEFAULT_AUTO_PARTS_PALETTE.length, 14);
  assert.deepEqual(DEFAULT_AUTO_PARTS_PALETTE[0], { part: "hair", hex: "#6f2f11" });
  assert.ok(Object.isFrozen(DEFAULT_AUTO_PARTS_PALETTE));
});

test("no settings file reads as jobs off and the default palette", (t) => {
  const root = repo(t);
  assert.deepEqual(readCharacterSettings(root), {
    jobs: false,
    autoPartsPalette: [...DEFAULT_AUTO_PARTS_PALETTE],
  });
  assert.equal(existsSync(file(root)), false);
});

test("a write patches, persists and reads back the same shape", (t) => {
  const root = repo(t);
  const palette = [
    { part: "top", hex: "#112233" },
    { part: "boots", hex: "#445566" },
  ];
  assert.deepEqual(writeCharacterSettings(root, { autoPartsPalette: palette }), {
    jobs: false,
    autoPartsPalette: palette,
  });
  assert.deepEqual(writeCharacterSettings(root, { jobs: true }), {
    jobs: true,
    autoPartsPalette: palette,
  });
  assert.deepEqual(readCharacterSettings(root), { jobs: true, autoPartsPalette: palette });
  assert.deepEqual(JSON.parse(readFileSync(file(root), "utf8")), {
    jobs: true,
    autoPartsPalette: palette,
  });
});

test("an invalid patch is refused and leaves the file unchanged", (t) => {
  const root = repo(t);
  writeCharacterSettings(root, { jobs: true });
  const before = readFileSync(file(root), "utf8");
  for (const patch of [
    { jobs: "yes" },
    { autoPartsPalette: [{ part: "top", hex: "red" }] },
    { autoPartsPalette: [{ part: "cape", hex: "#112233" }] },
    { autoPartsPalette: [] },
    { autoPartsPalette: [{ part: "top", hex: "#112233", extra: 1 }] },
    { other: 1 },
    null,
  ])
    assert.throws(() => writeCharacterSettings(root, patch), /Invalid character settings/);
  assert.equal(readFileSync(file(root), "utf8"), before);
});

test("a corrupt or partly invalid file falls back per field", (t) => {
  const root = repo(t);
  mkdirSync(join(root, ".playdreams", "var", "characters"), { recursive: true });
  writeFileSync(file(root), "{oops");
  assert.deepEqual(readCharacterSettings(root).jobs, false);
  writeFileSync(file(root), JSON.stringify({ jobs: true, autoPartsPalette: "x" }));
  assert.deepEqual(readCharacterSettings(root), {
    jobs: true,
    autoPartsPalette: [...DEFAULT_AUTO_PARTS_PALETTE],
  });
});
