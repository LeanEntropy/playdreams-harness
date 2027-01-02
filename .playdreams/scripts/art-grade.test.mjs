import assert from "node:assert/strict";
import test from "node:test";
import {
  gradeAssetCoverage,
  gradeEntity,
  gradeLayering,
  gradePieces,
  gradePivots,
  gradeReport,
  gradeStates,
} from "./art-grade.mjs";

const tilePieces = [
  { id: "tile-body", assetKind: "plain-sprite", pivot: { x: 0.5, y: 0.5 } },
  { id: "tile-face-symbol", assetKind: "plain-sprite", pivot: { x: 0.5, y: 0.5 } },
  { id: "tile-count-badge", assetKind: "plain-sprite", optional: true },
];

test("a symbol drawn as TEXT is blocking: no file can be dropped into it", () => {
  const f = gradePieces(tilePieces, [
    { id: "tile-body", accepts: "image" },
    { id: "tile-face-symbol", accepts: "text" },
  ]);
  const blocking = f.filter((x) => x.severity === "blocking");
  assert.equal(blocking.length, 1, "only the text slot blocks; the badge is optional");
  assert.equal(blocking[0].kind, "not-an-image-slot");
  assert.equal(blocking[0].piece, "tile-face-symbol");
  assert.equal(f.find((x) => x.piece === "tile-count-badge").severity, "degraded");
});

test("a missing REQUIRED piece is blocking; a missing OPTIONAL piece is only degraded", () => {
  const f = gradePieces(tilePieces, [{ id: "tile-body", accepts: "image" }]);
  const byPiece = Object.fromEntries(f.map((x) => [x.piece, x]));
  assert.equal(byPiece["tile-face-symbol"].severity, "blocking");
  assert.equal(byPiece["tile-face-symbol"].kind, "no-slot");
  assert.equal(byPiece["tile-count-badge"].severity, "degraded");
});

test("a flat slot cannot receive a 9-slice asset", () => {
  const derived = [{ id: "popup-frame-nine-slice", assetKind: "9-slice" }];
  const flat = gradePieces(derived, [{ id: "popup-frame-nine-slice", accepts: "image" }]);
  assert.equal(flat.filter((x) => x.kind === "flat-slot-for-sliced-asset").length, 1);
  const sliced = gradePieces(derived, [
    { id: "popup-frame-nine-slice", accepts: "image", nineSlice: true },
  ]);
  assert.equal(sliced.length, 0);
});

test("an extra target slot is a note, never a failure", () => {
  const f = gradePieces(
    [{ id: "a", assetKind: "plain-sprite" }],
    [
      { id: "a", accepts: "image" },
      { id: "spare", accepts: "image" },
    ],
  );
  assert.deepEqual(
    f.map((x) => [x.kind, x.severity]),
    [["extra-slot", "note"]],
  );
});

test("gradeLayering compares only the shared pieces, in order", () => {
  assert.deepEqual(gradeLayering(["body", "symbol", "badge"], ["body", "symbol", "badge"]), []);
  assert.deepEqual(gradeLayering(["body", "symbol"], ["body", "symbol", "extra"]), []);
  const swapped = gradeLayering(["body", "symbol"], ["symbol", "body"]);
  assert.equal(swapped.length, 1);
  assert.equal(swapped[0].kind, "layer-order");
  // Fewer than two shared pieces is not an order at all.
  assert.deepEqual(gradeLayering(["body"], ["body"]), []);
});

test("gradeStates: separate-art needs a slot, a tint does not", () => {
  const derived = [
    { name: "blocked", mechanism: "tint", decidable: true },
    { name: "matched", mechanism: "separate-art", decidable: true },
    { name: "selected", mechanism: "undetermined", decidable: false },
  ];
  const none = gradeStates(derived, []);
  assert.equal(none.find((f) => f.detail.includes('"blocked"')).severity, "note");
  assert.equal(none.find((f) => f.detail.includes('"matched"')).severity, "blocking");
  assert.equal(
    none.some((f) => f.detail.includes("selected")),
    false,
    "an undecidable state is never graded",
  );

  const wrong = gradeStates(derived, [
    { name: "blocked", mechanism: "separate-art" },
    { name: "matched", mechanism: "separate-art" },
  ]);
  assert.equal(wrong.length, 1);
  assert.equal(wrong[0].kind, "state-mechanism");
  assert.equal(wrong[0].severity, "degraded");
});

test("gradePivots tolerates the assumption-sized difference and flags a real one", () => {
  const pieces = [{ id: "a", pivot: { x: 0.5, y: 0.5, provenance: "assumed-centre" } }];
  assert.deepEqual(gradePivots(pieces, [{ id: "a", pivot: { x: 0.51, y: 0.5 } }]), []);
  const off = gradePivots(pieces, [{ id: "a", pivot: { x: 0, y: 0 } }]);
  assert.equal(off.length, 1);
  assert.equal(off[0].severity, "degraded");
  assert.ok(off[0].detail.includes("assumed-centre"));
});

test("gradeEntity reports a wholly absent entity as missing, not matched", () => {
  const g = gradeEntity({ id: "popup-frame", pieceCountLowerBound: 1, pieces: [] }, undefined);
  assert.equal(g.verdict, "missing");
  assert.equal(g.findings[0].severity, "blocking");
  assert.equal(g.pieceCountTarget, 0);
});

test("gradeEntity is mismatched whenever anything blocking is found", () => {
  const derived = {
    id: "tile",
    pieceCountLowerBound: 2,
    pieces: tilePieces,
    layering: ["tile-body", "tile-face-symbol"],
    states: [{ name: "blocked", mechanism: "tint", decidable: true }],
  };
  const bad = gradeEntity(derived, {
    id: "tile",
    slots: [{ id: "tile-body", accepts: "image" }],
    layering: ["tile-body"],
    states: [{ name: "blocked", mechanism: "tint" }],
  });
  assert.equal(bad.verdict, "mismatched");
  assert.ok(bad.blockingCount >= 1);
  assert.equal(bad.findings[0].severity, "blocking", "findings are sorted worst-first");

  const good = gradeEntity(derived, {
    id: "tile",
    slots: [
      { id: "tile-body", accepts: "image", pivot: { x: 0.5, y: 0.5 } },
      { id: "tile-face-symbol", accepts: "image", pivot: { x: 0.5, y: 0.5 } },
      { id: "tile-count-badge", accepts: "image" },
    ],
    layering: ["tile-body", "tile-face-symbol"],
    states: [{ name: "blocked", mechanism: "tint" }],
  });
  assert.equal(good.verdict, "matched");
  assert.equal(good.blockingCount, 0);
});

test("gradeAssetCoverage counts assets with EXACTLY one slot, and names the rest", () => {
  const assets = [
    { id: "body", file: "a.png" },
    { id: "sym-1", file: "b.png" },
    { id: "orphan", file: "c.png" },
    { id: "double", file: "d.png" },
  ];
  const slots = [
    { id: "tile-body", accepts: "image", assetIds: ["body"] },
    { id: "tile-face-symbol", accepts: "image", assetIds: ["sym-1", "double"] },
    { id: "other", accepts: "image", assetIds: ["double"] },
    { id: "label", accepts: "text", assetIds: ["orphan"] },
  ];
  const c = gradeAssetCoverage(assets, slots);
  assert.equal(c.total, 4);
  assert.equal(c.oneSlot, 2);
  assert.deepEqual(c.noSlot, ["orphan"], "a text slot never counts as a home for an image");
  assert.deepEqual(c.ambiguous, ["double"]);
});

test("gradeReport summarizes and survives empty documents without throwing", () => {
  const empty = gradeReport(null, null);
  assert.deepEqual(empty.summary, { matched: 0, mismatched: 0, missing: 0, blockingFindings: 0 });
  assert.equal(empty.assetCoverage.total, 0);

  const r = gradeReport(
    { video: "v.mp4", entities: [{ id: "tile", pieceCountLowerBound: 2, pieces: tilePieces }] },
    { entities: [], realAssets: [] },
  );
  assert.equal(r.summary.missing, 1);
  assert.equal(r.derivedFrom, "v.mp4");
});
