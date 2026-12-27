import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACCEPTS,
  ASSET_KINDS,
  indexClaims,
  promote,
  SLOT_STATES,
  satisfiesStructuralRequirement,
  slotReport,
  validateSlot,
  validateSlots,
} from "./slots.mjs";

// The load-bearing tests here are NEGATIVE: the slot contract exists to stop a
// template default from being reported as a reference measurement.

const trace = {
  claims: [
    { id: "GEOM-001", field: "tile.size", value: { aspect: 0.8257 }, confidence: "high" },
    { id: "RULE-005", field: "tray.capacity", unknown: true, reason: "not readable from footage" },
  ],
};
const claimIndex = indexClaims(trace);

const measured = {
  id: "board-tile",
  screen: "main-board",
  state: "measured-reference",
  canvas: { w: 112, h: 136 },
  pivot: { x: 0.5, y: 0.5 },
  contentBounds: { x: 0, y: 0, w: 112, h: 136 },
  representation: "static",
  // Composition is required from measured-reference on: a slot claiming reference
  // evidence is claiming replaceability, and replaceability is these two fields.
  entity: "tile",
  piece: "tile-body",
  layer: 0,
  accepts: "image",
  assetKind: "plain-sprite",
  measuredFrom: ["GEOM-001"],
};

test("a provisional-template slot does NOT satisfy the structural requirement", () => {
  const provisional = { ...measured, state: "provisional-template", measuredFrom: [] };
  assert.equal(satisfiesStructuralRequirement(provisional), false);
  assert.equal(satisfiesStructuralRequirement(measured), true);
  const report = slotReport({ slots: [provisional, measured] });
  assert.deepEqual(report.satisfyStructuralRequirement, ["board-tile"]);
  assert.deepEqual(report.provisionalOnly, ["board-tile"]);
});

test("promotion past provisional-template without a backing claim is refused", () => {
  const bare = { ...measured, state: "provisional-template", measuredFrom: undefined };
  assert.throws(() => promote(bare, "measured-reference", { claimIndex }), /requires measuredFrom/);
});

test("promotion backed by a claim the trace REFUSED is rejected — a refusal is not a measurement", () => {
  const bad = { ...measured, state: "provisional-template", measuredFrom: ["RULE-005"] };
  assert.throws(() => promote(bad, "measured-reference", { claimIndex }), /REFUSED/);
});

test("promotion citing a claim id absent from the trace is rejected", () => {
  const bad = { ...measured, state: "provisional-template", measuredFrom: ["GEOM-999"] };
  assert.throws(
    () => promote(bad, "measured-reference", { claimIndex }),
    /absent from the reference trace/,
  );
});

test("promotion cannot skip states, and cannot demote", () => {
  const p = { ...measured, state: "provisional-template" };
  assert.throws(() => promote(p, "implemented", { claimIndex }), /refusing to skip/);
  assert.throws(
    () => promote(measured, "provisional-template", { claimIndex }),
    /refusing to demote/,
  );
  assert.equal(promote(measured, "implemented", { claimIndex }).state, "implemented");
});

test("measured-reference requires contentBounds — canvas dimensions alone are not the contract", () => {
  const noBounds = { ...measured, contentBounds: undefined };
  const { ok, errors } = validateSlot(noBounds, { claimIndex });
  assert.equal(ok, false);
  assert.match(errors.join(" "), /requires contentBounds/);
});

test("a tween slot has no frame count to violate", () => {
  const tween = { ...measured, representation: "tween", durationS: 0.28 };
  assert.equal(validateSlot(tween, { claimIndex }).ok, true);
  const smuggled = { ...tween, frameCount: 8 };
  const { ok, errors } = validateSlot(smuggled, { claimIndex });
  assert.equal(ok, false);
  assert.match(
    errors.join(" "),
    /frame count is locked ONLY when frame animation is deliberately chosen/,
  );
});

test("frames slots accept a frame count", () => {
  assert.equal(
    validateSlot({ ...measured, representation: "frames", frameCount: 6 }, { claimIndex }).ok,
    true,
  );
});

test("contentBounds escaping the canvas is rejected", () => {
  const bad = { ...measured, contentBounds: { x: 10, y: 0, w: 112, h: 136 } };
  assert.match(validateSlot(bad).errors.join(" "), /escapes canvas/);
});

test("a pivot outside 0..1 is rejected (it is normalized, not pixels)", () => {
  assert.match(
    validateSlot({ ...measured, pivot: { x: 56, y: 68 } }).errors.join(" "),
    /normalized to 0\.\.1/,
  );
});

test("an unknown state is rejected and the state list is the documented lifecycle", () => {
  assert.deepEqual(SLOT_STATES, [
    "provisional-template",
    "measured-reference",
    "implemented",
    "replacement-locked",
  ]);
  assert.match(
    validateSlot({ ...measured, state: "done" }).errors.join(" "),
    /state must be one of/,
  );
});

test("duplicate slot ids are rejected", () => {
  const { ok, errors } = validateSlots({ slots: [measured, { ...measured }] }, { trace });
  assert.equal(ok, false);
  assert.match(errors.join(" "), /duplicate slot id/);
});

// ── composition: the fields the art stage added ──

test("a measured-reference slot must say what it ACCEPTS and what kind of asset it is", () => {
  const { accepts, assetKind, ...bare } = measured;
  const errs = validateSlot(bare, { claimIndex }).errors.join(" | ");
  assert.match(errs, /requires accepts/);
  assert.match(errs, /requires assetKind/);
  // A provisional slot is not claiming replaceability, so it is not held to it.
  assert.deepEqual(
    validateSlot({ ...bare, state: "provisional-template", measuredFrom: [] }).errors,
    [],
  );
});

test("a symbol drawn as TEXT is a legal slot, and is visibly NOT an image slot", () => {
  const textSlot = {
    ...measured,
    id: "tile-face-symbol",
    piece: "tile-face-symbol",
    accepts: "text",
  };
  assert.equal(validateSlot(textSlot, { claimIndex }).ok, true, "declaring it is legal");
  const report = slotReport({ slots: [measured, textSlot] });
  assert.equal(report.imageSlots, 1);
  assert.deepEqual(report.nonImageSlots, ["tile-face-symbol"]);
});

test("a nine-slice slot without slice insets is rejected, and insets elsewhere are too", () => {
  const sliced = { ...measured, id: "popup-frame", assetKind: "nine-slice" };
  assert.match(
    validateSlot(sliced, { claimIndex }).errors.join(" "),
    /requires integer sliceInsets/,
  );
  const ok = { ...sliced, sliceInsets: { left: 24, top: 24, right: 24, bottom: 24 } };
  assert.deepEqual(validateSlot(ok, { claimIndex }).errors, []);
  const stray = { ...measured, sliceInsets: { left: 1, top: 1, right: 1, bottom: 1 } };
  assert.match(
    validateSlot(stray, { claimIndex }).errors.join(" "),
    /sliceInsets are declared but assetKind/,
  );
});

test("enums are rejected loudly rather than defaulted", () => {
  assert.match(
    validateSlot({ ...measured, accepts: "maybe" }, { claimIndex }).errors.join(" "),
    /accepts must be one of/,
  );
  assert.match(
    validateSlot({ ...measured, assetKind: "blob" }, { claimIndex }).errors.join(" "),
    /assetKind must be one of/,
  );
  assert.match(
    validateSlot({ ...measured, layer: 1.5 }, { claimIndex }).errors.join(" "),
    /layer must be an integer/,
  );
  assert.match(
    validateSlot({ ...measured, variantCount: 0 }, { claimIndex }).errors.join(" "),
    /variantCount must be a positive integer/,
  );
  assert.deepEqual(ACCEPTS, ["image", "text", "code-drawn"]);
  assert.ok(ASSET_KINDS.includes("nine-slice"));
});

test("slotReport counts DROPPABLE ASSETS, not just slots", () => {
  const symbols = {
    ...measured,
    id: "tile-face-symbol",
    piece: "tile-face-symbol",
    accepts: "image",
    variantCount: 42,
  };
  const report = slotReport({ slots: [measured, symbols] });
  assert.equal(report.imageSlots, 2);
  assert.equal(report.droppableAssets, 43, "one body plus forty-two symbols");
  assert.deepEqual(report.entities, ["tile"]);
});
