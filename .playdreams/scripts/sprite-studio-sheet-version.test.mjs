import assert from "node:assert/strict";
import { test } from "node:test";
import { spriteFramesTres } from "./sprite-studio-emit-godot.mjs";
import { phaserAnimsFile, phaserAtlas } from "./sprite-studio-emit-phaser.mjs";
import {
  assertCompleteSheet,
  BODY_FIELDS,
  parseSheetMeta,
  REQUIRED_FIELDS,
  SHEET_VERSION,
  sheetVersionOf,
  upgradeNeutralSheet,
} from "./sprite-studio-neutral.mjs";

// A complete, hand-built sprite-studio-neutral FORMAT-1 sheet — the migration fixture. Every field
// the validator requires is present with a valid value; nothing here reads the disk, so the migration
// and the reader are exercised as pure functions.
const f1 = () => ({
  format: "sprite-studio-neutral",
  formatVersion: 1,
  name: "walk",
  sheet: "walk.png",
  frameCount: 2,
  columns: 2,
  rows: 1,
  cellWidth: 4,
  cellHeight: 4,
  sheetWidth: 8,
  sheetHeight: 4,
  fps: 8,
  loop: true,
  pivot: { x: 0.5, y: 0.875 },
  characterId: "hero",
  actionId: "walk",
  kind: "loop",
  canvas: { width: 4, height: 4, anchorType: "foot", anchorX: 2, anchorY: 4 },
  pixelsPerUnit: 3,
  page: { image: "walk.png", sha256: "deadbeef", width: 8, height: 4 },
  frames: [
    { index: 0, sourceFrame: 1, x: 0, y: 0, w: 4, h: 4 },
    { index: 1, sourceFrame: 5, x: 4, y: 0, w: 4, h: 4 },
  ],
  order: [0, 1, 0],
  sourceFps: 24,
  stride: 1,
  pingpong: false,
  events: [{ name: "hit", pos: 1 }],
  registration: { baked: true, recipeVersion: 1, anchorAction: "walk", anchorHash: "abc" },
  texture: { filter: "nearest", mipmaps: false, padding: 0, extrude: 0 },
  provenance: {
    providerId: null,
    modelId: null,
    takeId: "t-001",
    promptSha256: null,
    generatedAt: null,
    matteVerdict: "keyed-accepted",
  },
  fingerprint: "f00d",
  source: "sprite-studio",
});

test("upgradeNeutralSheet is a pure format-1 -> version-2 transform: version replaces format, body identical", () => {
  const before = f1();
  const v2 = upgradeNeutralSheet(before);
  assert.equal(v2.version, SHEET_VERSION);
  assert.equal(v2.format, undefined, "format is dropped");
  assert.equal(v2.formatVersion, undefined, "formatVersion is dropped");
  // Every shared body field survives byte-for-byte; only the discriminator changed.
  for (const k of BODY_FIELDS) assert.deepEqual(v2[k], before[k], k);
  // Pure: the input is not mutated.
  assert.deepEqual(before, f1());
  // One-directional: an already-migrated (version-2) sheet is refused, not migrated again.
  assert.throws(
    () => upgradeNeutralSheet(v2),
    (e) => e.code === "BAD_FIELD",
  );
  // A partial format-1 input is refused before any transform.
  const partial = f1();
  delete partial.stride;
  assert.throws(
    () => upgradeNeutralSheet(partial),
    (e) => e.code === "BAD_FIELD",
  );
});

test("one reader loads BOTH a format-1 and a version-2 sheet into the same body", () => {
  const one = parseSheetMeta(JSON.stringify(f1()));
  const two = parseSheetMeta(JSON.stringify(upgradeNeutralSheet(f1())));
  assert.equal(sheetVersionOf(one), "format-1");
  assert.equal(sheetVersionOf(two), "version-2");
  for (const k of BODY_FIELDS) assert.deepEqual(two[k], one[k], k);
  // REQUIRED_FIELDS is the format-1 field set = the shared body plus its two discriminator keys.
  assert.deepEqual(REQUIRED_FIELDS, ["format", "formatVersion", ...BODY_FIELDS]);
});

test("an unknown format or version fails closed with UNSUPPORTED_SHEET_VERSION, distinct from corruption", () => {
  const unknownVersion = { ...f1(), format: undefined, formatVersion: undefined, version: 3 };
  const unknownFormatVersion = { ...f1(), formatVersion: 999 };
  const noDiscriminator = { ...f1(), format: undefined, formatVersion: undefined };
  for (const bad of [unknownVersion, unknownFormatVersion, noDiscriminator])
    assert.throws(
      () => parseSheetMeta(JSON.stringify(bad)),
      (e) => e.code === "UNSUPPORTED_SHEET_VERSION",
    );
  // Unparseable bytes and a structurally-broken body of a KNOWN version are CORRUPTION (BAD_SHEET),
  // never UNSUPPORTED_SHEET_VERSION — the three outcomes stay apart.
  assert.throws(
    () => parseSheetMeta("{ not json"),
    (e) => e.code === "BAD_SHEET",
  );
  const brokenV2 = { ...upgradeNeutralSheet(f1()), order: [99] };
  assert.throws(
    () => parseSheetMeta(JSON.stringify(brokenV2)),
    (e) => e.code === "BAD_SHEET",
  );
  // assertCompleteSheet accepts a valid version-2 object directly.
  assert.equal(assertCompleteSheet(upgradeNeutralSheet(f1())).version, SHEET_VERSION);
});

test("every emitter reads through the one reader: a format-1 sheet and its version-2 migration emit byte-identically", () => {
  const one = parseSheetMeta(JSON.stringify(f1()));
  const two = parseSheetMeta(JSON.stringify(upgradeNeutralSheet(f1())));
  assert.equal(
    spriteFramesTres({ characterId: "hero", sheets: [two] }),
    spriteFramesTres({ characterId: "hero", sheets: [one] }),
    "Godot .tres identical across versions",
  );
  assert.deepEqual(phaserAtlas(two), phaserAtlas(one), "Phaser atlas identical across versions");
  assert.deepEqual(
    phaserAnimsFile([two]),
    phaserAnimsFile([one]),
    "Phaser anims identical across versions",
  );
});
