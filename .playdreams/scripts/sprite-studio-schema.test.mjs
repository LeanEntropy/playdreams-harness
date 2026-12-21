// .playdreams/scripts/sprite-studio-schema.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyScalarPatch,
  assertSpriteSetVersion,
  getPath,
  KINDS,
  libraryEntry,
  newLibrary,
  newSpriteSet,
  PATCHABLE,
  SPRITE_SET_VERSION,
  setPath,
} from "./sprite-studio-schema.mjs";

const NOW = "2026-09-09T10:02:11.004Z";
const fresh = () =>
  newSpriteSet({ id: "goblin", displayName: "Goblin", kind: "character", now: NOW });

test("newSpriteSet produces a complete v3 document at rev 1 with no primary reference", () => {
  const s = fresh();
  assert.equal(s.version, 3);
  assert.equal(SPRITE_SET_VERSION, 3);
  assert.equal(s.rev, 1);
  assert.equal(s.id, "goblin");
  assert.equal(s.displayName, "Goblin");
  assert.equal(s.kind, "character");
  assert.equal(s.createdAt, NOW);
  assert.equal(s.updatedAt, NOW);
  assert.equal(s.identity.referenceImageId, null);
  assert.deepEqual(s.identity.references, []);
  // The allocation counter left the sprite set entirely when ids became store-owned.
  assert.equal("refCounter" in s.identity, false);
  assert.equal(s.render.palette.refImageId, null);
  assert.equal("refRev" in s.render.palette, false);
  assert.equal(s.registration.anchorRefImageId, null);
  assert.equal("anchorRefRev" in s.registration, false);
  assert.equal(s.render.chromaKey, "#FF00FF");
  assert.equal(s.render.maxDim, 260);
  assert.equal(s.render.matte.mode, "soft");
  assert.equal(s.render.matte.componentPolicy, "temporal");
  assert.equal(s.render.palette.colors, 24);
  assert.equal(s.canvas.anchorType, "foot");
  assert.deepEqual(s.actions, []);
  assert.deepEqual(s.totals, {
    generations: 0,
    imageGenerations: 0,
    chargedUsd: 0,
    reservedUsd: 0,
    unknownUsd: 0,
  });
});

test("an effect anchors on center; kinds are the documented three", () => {
  assert.deepEqual(KINDS, ["character", "effect", "prop"]);
  assert.equal(
    newSpriteSet({ id: "fire-burst", displayName: "Fire", kind: "effect", now: NOW }).canvas
      .anchorType,
    "center",
  );
  assert.throws(
    () => newSpriteSet({ id: "x", displayName: "X", kind: "monster", now: NOW }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.throws(
    () => newSpriteSet({ id: "Goblin", displayName: "G", kind: "character", now: NOW }),
    (e) => e.code === "BAD_ID",
  );
});

test("libraryEntry is derived entirely from the sprite set", () => {
  const s = fresh();
  s.identity.references.push({ imageId: "i-003" }, { imageId: "i-012" });
  s.identity.referenceImageId = "i-012";
  s.totals.chargedUsd = 1.33;
  const e = libraryEntry(s);
  assert.deepEqual(e, {
    id: "goblin",
    displayName: "Goblin",
    kind: "character",
    createdAt: NOW,
    updatedAt: NOW,
    referenceCount: 2,
    actionCount: 0,
    exportableCount: 0,
    spendUsd: 1.33,
    thumbRef: { kind: "image", imageId: "i-012" },
  });
  assert.equal(newLibrary().entries.length, 0);
});

test("applyScalarPatch accepts only named scalar fields, one at a time", () => {
  const s = fresh();
  const { doc, changed } = applyScalarPatch(s, {
    displayName: "Goblin Scout",
    "render.maxDim": 320,
  });
  assert.equal(doc.displayName, "Goblin Scout");
  assert.equal(getPath(doc, "render.maxDim"), 320);
  assert.deepEqual(changed.sort(), ["displayName", "render.maxDim"]);
});

test("applyScalarPatch refuses a whole nested object, an unknown field and a bad value", () => {
  const s = fresh();
  assert.throws(
    () => applyScalarPatch(s, { identity: { descriptor: "x" } }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.throws(
    () => applyScalarPatch(s, { "identity.references": [] }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.throws(
    () => applyScalarPatch(s, { rev: 99 }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.throws(
    () => applyScalarPatch(s, { "render.maxDim": 0 }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.throws(
    () => applyScalarPatch(s, { "render.matte.distanceInner": 2 }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.throws(
    () => applyScalarPatch(s, { "render.matte.mode": "hard-threshold" }),
    (e) => e.code === "BAD_FIELD",
  );
  assert.equal(PATCHABLE.has("render.palette.colors"), true);
  assert.equal(
    PATCHABLE.has("identity.referenceImageId"),
    false,
    "primary moves through its own endpoint",
  );
  assert.equal(PATCHABLE.has("identity.referenceRev"), false, "the v2 spelling is gone entirely");
});

test("applyScalarPatch refuses to rename a character to an empty displayName", () => {
  const s = fresh();
  assert.throws(
    () => applyScalarPatch(s, { displayName: "" }),
    (e) => e.code === "BAD_FIELD",
    "an empty displayName must be rejected the same way newSpriteSet rejects one",
  );
  assert.throws(
    () => applyScalarPatch(s, { displayName: "   " }),
    (e) => e.code === "BAD_FIELD",
    "an all-whitespace displayName must be rejected too",
  );
});

const UNSAFE_SEGMENT_NAMES = ["__proto__", "constructor", "prototype"];

test("getPath refuses __proto__/constructor/prototype at every position", () => {
  const s = fresh();
  for (const name of UNSAFE_SEGMENT_NAMES) {
    assert.equal(getPath(s, name), undefined, `${name} alone must not resolve`);
    assert.equal(getPath(s, `${name}.x`), undefined, `${name} as an intermediate segment`);
    assert.equal(getPath(s, `identity.${name}`), undefined, `${name} as the final segment`);
  }
});

test("setPath refuses __proto__/constructor/prototype at every position", () => {
  for (const name of UNSAFE_SEGMENT_NAMES) {
    assert.throws(
      () => setPath(fresh(), name, "evil"),
      (e) => e.code === "BAD_FIELD",
      `${name} alone`,
    );
    assert.throws(
      () => setPath(fresh(), `${name}.x`, "evil"),
      (e) => e.code === "BAD_FIELD",
      `${name} as an intermediate segment`,
    );
    assert.throws(
      () => setPath(fresh(), `identity.${name}`, "evil"),
      (e) => e.code === "BAD_FIELD",
      `${name} as the final segment`,
    );
  }
});

test("the prototype-pollution guard actually prevents pollution, not just throws", () => {
  assert.throws(
    () => setPath(fresh(), "__proto__.polluted", "yes"),
    (e) => e.code === "BAD_FIELD",
  );
  assert.equal({}.polluted, undefined, "Object.prototype must be untouched after the attempt");
  assert.throws(
    () => setPath(fresh(), "identity.constructor.polluted", "yes"),
    (e) => e.code === "BAD_FIELD",
  );
  assert.equal({}.polluted, undefined, "Object.prototype must still be untouched");
});

// One [key, acceptValue, rejectValue] row per PATCHABLE entry. Reject values are chosen to
// exercise real coercer holes, not just "out of range": NaN/Infinity (int/unit), a number
// where a string is meant and vice versa, null, undefined, and an array standing in for a
// scalar — not just an over-the-max value on every row.
const PATCH_CASES = [
  ["displayName", "Goblin Scout", "x".repeat(121)],
  ["identity.descriptor", "a rugged battle-worn look", 42],
  ["identity.styleNotes", "warm earthy palette", null],
  ["render.maxDim", 512, Number.NaN],
  ["render.autocrop", false, "yes"],
  ["render.matte.mode", "hard", "hard-threshold"],
  ["render.matte.distanceInner", 0.5, Number.POSITIVE_INFINITY],
  ["render.matte.distanceOuter", 0.9, -0.1],
  ["render.matte.despill", false, 1],
  ["render.matte.componentPolicy", "largest", ["temporal"]],
  ["render.matte.minComponentPx", 10, -5],
  ["render.matte.minPersistenceFrames", 5, 0],
  ["render.palette.colors", 16, 300],
  ["canvas.width", 128, 3],
  ["canvas.height", 128, 9000],
  ["canvas.anchorType", "center", "top-left"],
  ["canvas.anchorX", 64, -1],
  ["canvas.anchorY", 64, undefined],
  ["registration.anchorAction", "idle", "x".repeat(65)],
];

test("every PATCHABLE entry accepts a valid value and rejects an invalid one", () => {
  assert.equal(
    PATCH_CASES.length,
    PATCHABLE.size,
    "the table must cover every PATCHABLE entry, no more and no fewer",
  );
  for (const [key, goodValue, badValue] of PATCH_CASES) {
    assert.equal(PATCHABLE.has(key), true, `${key} must be a real PATCHABLE key`);

    const { doc, changed } = applyScalarPatch(fresh(), { [key]: goodValue });
    assert.deepEqual(
      getPath(doc, key),
      goodValue,
      `${key} should accept ${JSON.stringify(goodValue)}`,
    );
    assert.deepEqual(
      changed,
      [key],
      `${key}'s accept case should report exactly one changed field`,
    );

    assert.throws(
      () => applyScalarPatch(fresh(), { [key]: badValue }),
      (e) => e.code === "BAD_FIELD",
      `${key} should reject ${JSON.stringify(badValue)}`,
    );
  }
});

test("version 2 is REFUSED on read, not converted", () => {
  assert.doesNotThrow(() => assertSpriteSetVersion(fresh(), "goblin"));
  for (const doc of [{ version: 2 }, { version: 1 }, { version: "3" }, {}, null, undefined])
    assert.throws(
      () => assertSpriteSetVersion(doc, "goblin"),
      (e) => e.code === "BAD_FIELD" && e.message.includes("goblin"),
      `${JSON.stringify(doc)} must be refused`,
    );
});
