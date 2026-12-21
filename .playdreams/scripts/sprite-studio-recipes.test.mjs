import assert from "node:assert/strict";
import { test } from "node:test";
import {
  anchorRecipe,
  canonicalJson,
  cleanRecipe,
  exportRecipe,
  hashRecipe,
  normalizedRecipe,
  referenceInvalidation,
  selectionRecipe,
  sheetRecipe,
  stageOf,
} from "./sprite-studio-recipes.mjs";

test("canonicalJson sorts keys and formats numbers platform-independently", () => {
  assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
  assert.equal(canonicalJson({ n: [3, 1, 2] }), '{"n":[3,1,2]}', "array order is data, not sorted");
  assert.equal(canonicalJson({ x: 0.1 }), '{"x":"0.100000"}');
  assert.equal(canonicalJson({ x: 260 }), '{"x":260}');
  assert.equal(canonicalJson({ x: 1 / 3 }), '{"x":"0.333333"}');
  assert.throws(
    () => canonicalJson({ x: Number.NaN }),
    (e) => e.code === "BAD_FIELD",
  );
});

test("hashRecipe is stable across key order and changes with any input", () => {
  const a = hashRecipe({ clipSha: "aa", maxDim: 260 });
  const b = hashRecipe({ maxDim: 260, clipSha: "aa" });
  assert.equal(a, b);
  assert.equal(a.length, 64);
  assert.notEqual(a, hashRecipe({ clipSha: "aa", maxDim: 261 }));
});

const RENDER = {
  chromaKey: "#FF00FF",
  matte: {
    mode: "soft",
    distanceInner: 0.1,
    distanceOuter: 0.26,
    despill: true,
    componentPolicy: "temporal",
    minComponentPx: 24,
    minPersistenceFrames: 3,
  },
  autocrop: true,
  maxDim: 260,
  palette: { refKind: "reference", refRev: 2, colors: 24 },
};

test("the clean recipe carries the palette reference's BYTES, so a repoint changes it", () => {
  const base = cleanRecipe({ clipSha: "clip-a", render: RENDER, paletteRefSha: "ref-2-sha" });
  const repointed = cleanRecipe({ clipSha: "clip-a", render: RENDER, paletteRefSha: "ref-3-sha" });
  assert.notEqual(hashRecipe(base), hashRecipe(repointed));
  const otherTake = cleanRecipe({ clipSha: "clip-b", render: RENDER, paletteRefSha: "ref-2-sha" });
  assert.notEqual(hashRecipe(base), hashRecipe(otherTake));
  const looserMatte = cleanRecipe({
    clipSha: "clip-a",
    render: { ...RENDER, matte: { ...RENDER.matte, distanceOuter: 0.3 } },
    paletteRefSha: "ref-2-sha",
  });
  assert.notEqual(hashRecipe(base), hashRecipe(looserMatte));
});

test("the anchor recipe changes when the anchor reference changes", () => {
  const canvas = {
    width: 288,
    height: 288,
    anchorType: "foot",
    anchorX: 144,
    anchorY: 272,
    recipeVersion: 1,
  };
  const registration = { anchorAction: "idle", anchorTake: "t-001", anchorRefRev: 2 };
  const a = anchorRecipe({ canvas, registration, anchorRefSha: "ref-2-sha" });
  const b = anchorRecipe({ canvas, registration, anchorRefSha: "ref-3-sha" });
  assert.notEqual(hashRecipe(a), hashRecipe(b));
});

test("repointing the primary recomputes palette and anchor; adding a non-primary invalidates nothing", () => {
  const repoint = referenceInvalidation({
    before: { referenceImageId: "i-002" },
    after: { referenceImageId: "i-003" },
  });
  assert.deepEqual(repoint.recomputes.sort(), ["anchorHash", "cleanRecipe"]);
  assert.deepEqual(repoint.invalidates, [
    "clean",
    "matteReview",
    "selection",
    "normalized",
    "sheet",
    "exports",
  ]);
  const add = referenceInvalidation({
    before: { referenceImageId: "i-002" },
    after: { referenceImageId: "i-002" },
  });
  // A subject with no binding stays with no binding: also "unchanged", also invalidates nothing.
  const stillUnbound = referenceInvalidation({
    before: { referenceImageId: null },
    after: { referenceImageId: null },
  });
  assert.deepEqual(stillUnbound.invalidates, []);
  // An UNBIND is the repoint path with null as the destination — the same six artefacts go.
  const unbind = referenceInvalidation({
    before: { referenceImageId: "i-002" },
    after: { referenceImageId: null },
  });
  assert.equal(unbind.invalidates.length, 6);
  assert.deepEqual(add.recomputes, []);
  assert.deepEqual(add.invalidates, []);
});

test("stageOf is computed from artifact hashes, never from a status string", () => {
  assert.equal(stageOf({ takes: [], artifacts: {} }), "draft");
  assert.equal(stageOf({ takes: ["t-001"], selectedTake: null, artifacts: {} }), "takes");
  const clean = { clean: { takeId: "t-001", recipeHash: "c9" } };
  assert.equal(stageOf({ takes: ["t-001"], selectedTake: "t-001", artifacts: clean }), "extracted");
  const reviewed = {
    ...clean,
    matteReview: { takeId: "t-001", recipeHash: "c9", verdict: "keyed-accepted" },
  };
  assert.equal(
    stageOf({ takes: ["t-001"], selectedTake: "t-001", artifacts: reviewed }),
    "matte-reviewed",
  );
  const selected = { ...reviewed, selection: { recipeHash: "4a", dependsOn: "c9" } };
  assert.equal(
    stageOf({ takes: ["t-001"], selectedTake: "t-001", artifacts: selected }),
    "selected",
  );
  const packed = {
    ...selected,
    normalized: { recipeHash: "77", dependsOn: "4a" },
    sheet: { recipeHash: "1f", dependsOn: "77" },
  };
  assert.equal(
    stageOf({ takes: ["t-001"], selectedTake: "t-001", artifacts: packed }),
    "exportable",
  );
  // A broken dependsOn link drops the action back to the last sound stage.
  const broken = { ...packed, sheet: { recipeHash: "1f", dependsOn: "STALE" } };
  assert.equal(stageOf({ takes: ["t-001"], selectedTake: "t-001", artifacts: broken }), "packed");
});

test("stageOf caps at matte-reviewed for a non-accepting verdict even with valid downstream artifacts", () => {
  const withDownstream = {
    clean: { takeId: "t-001", recipeHash: "c9" },
    selection: { recipeHash: "4a", dependsOn: "c9" },
    normalized: { recipeHash: "77", dependsOn: "4a" },
    sheet: { recipeHash: "1f", dependsOn: "77" },
  };
  const rejected = {
    ...withDownstream,
    matteReview: { takeId: "t-001", recipeHash: "c9", verdict: "keyed-rejected" },
  };
  assert.equal(
    stageOf({ takes: ["t-001"], selectedTake: "t-001", artifacts: rejected }),
    "matte-reviewed",
    "a rejecting verdict must not be waved through by correctly-linked downstream hashes",
  );
});

test("stageOf advances past matte-reviewed for every one of the three accepting verdicts", () => {
  const withDownstream = {
    clean: { takeId: "t-001", recipeHash: "c9" },
    selection: { recipeHash: "4a", dependsOn: "c9" },
    normalized: { recipeHash: "77", dependsOn: "4a" },
    sheet: { recipeHash: "1f", dependsOn: "77" },
  };
  for (const verdict of ["keyed-accepted", "keyed-adjusted", "opaque"]) {
    const artifacts = {
      ...withDownstream,
      matteReview: { takeId: "t-001", recipeHash: "c9", verdict },
    };
    assert.equal(
      stageOf({ takes: ["t-001"], selectedTake: "t-001", artifacts }),
      "exportable",
      `verdict "${verdict}" should advance to exportable`,
    );
  }
});

test("selectionRecipe has the exact contract shape plan 2's picker depends on", () => {
  const input = { cleanHash: "c9", selectedSourceFrames: [1, 2, 3], pingpong: false };
  const base = selectionRecipe(input);
  assert.deepEqual(Object.keys(base).sort(), ["cleanHash", "pingpong", "selectedSourceFrames"]);
  const h = hashRecipe(base);
  assert.notEqual(h, hashRecipe(selectionRecipe({ ...input, cleanHash: "c8" })));
  assert.notEqual(h, hashRecipe(selectionRecipe({ ...input, selectedSourceFrames: [1, 2] })));
  assert.notEqual(h, hashRecipe(selectionRecipe({ ...input, pingpong: true })));
});

test("normalizedRecipe has the exact contract shape plan 2's canvas step depends on", () => {
  const input = {
    selectionHash: "4a",
    canvasRecipe: "e3",
    anchorHash: "aa",
    registrationOverride: null,
    registrationFrame: null,
  };
  const base = normalizedRecipe(input);
  assert.deepEqual(Object.keys(base).sort(), [
    "anchorHash",
    "canvasRecipe",
    "registrationFrame",
    "registrationOverride",
    "selectionHash",
  ]);
  const h = hashRecipe(base);
  assert.notEqual(h, hashRecipe(normalizedRecipe({ ...input, selectionHash: "4b" })));
  assert.notEqual(h, hashRecipe(normalizedRecipe({ ...input, canvasRecipe: "e4" })));
  assert.notEqual(h, hashRecipe(normalizedRecipe({ ...input, anchorHash: "ab" })));
  assert.notEqual(h, hashRecipe(normalizedRecipe({ ...input, registrationOverride: 5 })));
  assert.notEqual(h, hashRecipe(normalizedRecipe({ ...input, registrationFrame: 3 })));
});

test("sheetRecipe has the exact contract shape plan 2's pack step depends on", () => {
  const input = { normalizedHash: "77", maxColumns: 8, padding: 2, sheetEmitterVersion: 1 };
  const base = sheetRecipe(input);
  assert.deepEqual(Object.keys(base).sort(), [
    "maxColumns",
    "normalizedHash",
    "padding",
    "sheetEmitterVersion",
  ]);
  const h = hashRecipe(base);
  assert.notEqual(h, hashRecipe(sheetRecipe({ ...input, normalizedHash: "78" })));
  assert.notEqual(h, hashRecipe(sheetRecipe({ ...input, maxColumns: 9 })));
  assert.notEqual(h, hashRecipe(sheetRecipe({ ...input, padding: 3 })));
  assert.notEqual(h, hashRecipe(sheetRecipe({ ...input, sheetEmitterVersion: 2 })));
});

test("exportRecipe has the exact contract shape plan 3's exporter depends on", () => {
  const input = { sheetHashes: ["1f"], emitterVersion: 1, engine: "godot", mode: "release" };
  const base = exportRecipe(input);
  assert.deepEqual(Object.keys(base).sort(), ["emitterVersion", "engine", "mode", "sheetHashes"]);
  const h = hashRecipe(base);
  assert.notEqual(h, hashRecipe(exportRecipe({ ...input, sheetHashes: ["1f", "20"] })));
  assert.notEqual(h, hashRecipe(exportRecipe({ ...input, emitterVersion: 2 })));
  assert.notEqual(h, hashRecipe(exportRecipe({ ...input, engine: "unity" })));
  assert.notEqual(h, hashRecipe(exportRecipe({ ...input, mode: "debug" })));
});
