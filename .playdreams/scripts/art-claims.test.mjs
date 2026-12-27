import assert from "node:assert/strict";
import test from "node:test";
import { artClaims, mergeTraces } from "./art-claims.mjs";
import { indexClaims, validateSlot } from "./slots.mjs";

const structure = {
  video: "C:/clip.mp4",
  captureSize: { w: 576, h: 1280 },
  frozenAt: "2026-08-05T00:00:00.000Z",
  sampling: { gameplayFrames: 137, fps: 1 },
  entities: [
    {
      id: "tile",
      label: "Mahjong tile",
      screens: ["screen-01"],
      pieceCountLowerBound: 2,
      pieces: [
        {
          id: "tile-body",
          assetKind: "plain-sprite",
          layer: 0,
          sizeCapturePx: { w: 56, h: 70 },
          pivot: { x: 0.5, y: 0.5, provenance: "assumed-centre" },
          evidence: "invariant across 207 instances",
        },
        { id: "tile-face-symbol", assetKind: "plain-sprite", layer: 1 },
      ],
      layering: ["tile-body", "tile-face-symbol"],
      states: [
        { name: "blocked / covered", mechanism: "tint", separateArt: false, decidable: true },
        { name: "selected", mechanism: "undetermined", decidable: false, reason: "never held" },
      ],
    },
  ],
  couldNotDetermine: ["The tile's total asset extent."],
};

test("every entity yields a piece-count and a layering claim", () => {
  const t = artClaims(structure);
  const ids = t.claims.map((c) => c.id);
  assert.ok(ids.includes("ART-TILE-PIECES"));
  assert.ok(ids.includes("ART-TILE-LAYERING"));
  assert.ok(ids.includes("ART-TILE-TILE-BODY-GEOM"));
  const pieces = t.claims.find((c) => c.id === "ART-TILE-PIECES");
  assert.equal(pieces.value.lowerBound, 2);
  assert.equal(pieces.bound, "lower", "the footage ceiling travels on the claim");
  assert.equal(pieces.unknown, undefined);
});

test("an undecidable state becomes a REFUSED claim, never a measurement", () => {
  const t = artClaims(structure);
  const decided = t.claims.find((c) => c.id === "ART-TILE-STATE-BLOCKED-COVERED");
  assert.equal(decided.unknown, undefined);
  assert.equal(decided.tier, "observed");

  const refused = t.claims.find((c) => c.id === "ART-TILE-STATE-SELECTED");
  assert.equal(refused.unknown, true);
  assert.equal(refused.tier, "refused");
  assert.match(refused.reason, /never held/);
});

test("every couldNotDetermine entry becomes a refused claim automatically", () => {
  const t = artClaims(structure);
  const unknowns = t.claims.filter((c) => c.id.startsWith("ART-UNKNOWN-"));
  assert.equal(unknowns.length, 1);
  assert.equal(unknowns[0].unknown, true);
  assert.match(unknowns[0].statement, /total asset extent/);
});

test("a slot may be promoted on an art claim, and REFUSED on a refused one", () => {
  const trace = artClaims(structure);
  const claimIndex = indexClaims(trace);
  const base = {
    id: "tile-body",
    screen: "main-board",
    state: "measured-reference",
    canvas: { w: 56, h: 70 },
    contentBounds: { x: 0, y: 0, w: 56, h: 70 },
    pivot: { x: 0.5, y: 0.5 },
    representation: "static",
    // Composition fields the slot contract requires from measured-reference on.
    // This test is about CLAIM evidence, but a promoted slot must still say what
    // it accepts — otherwise validateSlot fails for an unrelated reason.
    accepts: "image",
    assetKind: "plain-sprite",
  };
  const good = validateSlot(
    { ...base, measuredFrom: ["ART-TILE-PIECES", "ART-TILE-TILE-BODY-GEOM"] },
    { claimIndex },
  );
  assert.deepEqual(good.errors, []);
  assert.equal(good.ok, true);

  const onRefusal = validateSlot(
    { ...base, measuredFrom: ["ART-TILE-STATE-SELECTED"] },
    { claimIndex },
  );
  assert.equal(onRefusal.ok, false);
  assert.ok(onRefusal.errors.some((e) => /REFUSED/.test(e)));

  const onGhost = validateSlot({ ...base, measuredFrom: ["ART-NOPE"] }, { claimIndex });
  assert.equal(onGhost.ok, false);
  assert.ok(onGhost.errors.some((e) => /absent from the reference trace/.test(e)));
});

test("artClaims refuses a document that is not a derived structure", () => {
  assert.throws(() => artClaims(null), /expected a derived art-structure document/);
  assert.throws(() => artClaims({ entities: "no" }), /expected a derived art-structure document/);
});

test("mergeTraces joins claim sets and refuses a colliding id", () => {
  const a = { claims: [{ id: "GEOM-001" }, { id: "GEOM-002" }] };
  const b = artClaims(structure);
  const merged = mergeTraces(a, b);
  assert.equal(merged.claims.length, 2 + b.claims.length);
  assert.ok(merged.claims.some((c) => c.id === "GEOM-001"));
  assert.ok(merged.claims.some((c) => c.id === "ART-TILE-PIECES"));

  assert.throws(() => mergeTraces(a, { claims: [{ id: "GEOM-001" }] }), /appears in two traces/);
  assert.equal(mergeTraces().claims.length, 0);
});
