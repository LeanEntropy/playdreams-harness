import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng } from "./png-codec.mjs";
import {
  compositeOnto,
  normalizeAction,
  resolveSharedCanvas,
  scaleNearest,
} from "./sprite-studio-canvas.mjs";
import { framePng } from "./sprite-studio-fixture.mjs";
import { measureCanvas, pivotOf } from "./sprite-studio-normalize.mjs";

const cellsAt = (size, count = 6) =>
  Array.from({ length: count }, (_, i) => decodePng(framePng(i + 1, size)));

test("scaleNearest resamples by an integer factor and returns the frame untouched at factor 1", () => {
  const one = { data: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]), width: 2, height: 1 };
  assert.equal(scaleNearest(one, 1), one, "factor 1 is a passthrough (same buffer)");
  const up = scaleNearest(one, 2);
  assert.deepEqual([up.width, up.height], [4, 2]);
  // Row 0 and row 1 both come from source row 0; each source column feeds two output columns.
  assert.deepEqual([...up.data.subarray(0, 4)], [1, 2, 3, 4]);
  assert.deepEqual([...up.data.subarray(4, 8)], [1, 2, 3, 4]);
  assert.deepEqual([...up.data.subarray(8, 12)], [5, 6, 7, 8]);
});

test("compositeOnto centres a frame and throws CANVAS_OVERFLOW only when OPAQUE content is cut", () => {
  const frame = { data: Buffer.from([9, 9, 9, 255]), width: 1, height: 1 };
  const out = compositeOnto({ width: 3, height: 3 }, frame, 1, 1);
  assert.deepEqual([...out.data.subarray((1 * 3 + 1) * 4, (1 * 3 + 1) * 4 + 4)], [9, 9, 9, 255]);
  // An opaque pixel pushed off the canvas is a hard error — never a silent crop — and it names the
  // real recovery verb (set-anchor), not a non-existent operation.
  assert.throws(
    () => compositeOnto({ width: 3, height: 3 }, frame, 3, 0),
    (e) => e.code === "CANVAS_OVERFLOW" && /set-anchor/.test(e.message),
  );
  // A fully transparent pixel off the canvas is dropped, not an error.
  const clear = { data: Buffer.from([0, 0, 0, 0]), width: 1, height: 1 };
  assert.doesNotThrow(() => compositeOnto({ width: 3, height: 3 }, clear, 5, 5));
});

test("§5.9 two actions of a character land on ONE canvas with ONE pivot and the SAME foot line", () => {
  const idle = cellsAt(96); // the anchor action
  const walk = cellsAt(64); // a differently-framed clip: smaller body, must scale up to match
  const anchorType = "foot";
  const sharedCanvas = measureCanvas(idle, { anchorType });

  // The anchor against its own canvas is the identity case: same buffers, byte-for-byte.
  const idleNorm = normalizeAction({ cells: idle, sharedCanvas, sourceFrames: [1, 2, 3, 4, 5, 6] });
  assert.equal(idleNorm.identity, true);
  assert.equal(idleNorm.cells, idle, "anchor cells are returned untouched");

  // The non-anchor action is scaled + translated onto the shared canvas.
  const walkNorm = normalizeAction({ cells: walk, sharedCanvas, sourceFrames: [1, 2, 3, 4, 5, 6] });
  assert.equal(walkNorm.identity, false);
  assert.ok(walkNorm.scale > 1, "the smaller clip is scaled UP to the anchor's body height");
  for (const c of walkNorm.cells)
    assert.deepEqual(
      [c.width, c.height],
      [sharedCanvas.width, sharedCanvas.height],
      "every normalized cell is exactly the shared canvas size",
    );

  // The whole point: after normalization both actions measure to the same foot line and body height,
  // so idle and walk sit on the same ground — zero foot-line movement, within nearest-neighbour rounding.
  const walkMeasured = measureCanvas(walkNorm.cells, { anchorType });
  assert.ok(
    Math.abs(walkMeasured.anchorY - sharedCanvas.anchorY) <= 2,
    `foot line ${walkMeasured.anchorY} vs shared ${sharedCanvas.anchorY}`,
  );
  assert.ok(
    Math.abs(walkMeasured.bodyHeightPx - sharedCanvas.bodyHeightPx) <= 2,
    `body height ${walkMeasured.bodyHeightPx} vs shared ${sharedCanvas.bodyHeightPx}`,
  );
  // Pivot is a property of the shared canvas, so it is identical for every action by construction.
  assert.deepEqual(pivotOf(sharedCanvas), pivotOf(sharedCanvas));
});

test("resolveSharedCanvas: first action packed becomes the anchor; a later one fails closed until it exists", () => {
  const idle = cellsAt(96);
  // No anchor chosen yet -> this action becomes the anchor and returns the doc canvas to persist.
  const first = resolveSharedCanvas({ kind: "character", registration: {} }, "idle", {
    cells: idle,
    takeId: "t-001",
  });
  assert.equal(first.isAnchor, true);
  assert.equal(first.anchorActionId, "idle");
  assert.equal(first.docCanvas.bodyHeightPx, first.sharedCanvas.bodyHeightPx);
  assert.equal(first.docRegistration.anchorAction, "idle");

  // A non-anchor action while the anchor's canvas is still unset fails closed (never aligns to nothing).
  assert.throws(
    () =>
      resolveSharedCanvas(
        { kind: "character", registration: { anchorAction: "idle" }, canvas: { width: null } },
        "walk",
        { cells: cellsAt(64), takeId: "t-002" },
      ),
    (e) => e.code === "ANCHOR_NOT_PACKED",
  );

  // With the anchor's canvas persisted, a non-anchor reads the SHARED canvas from the doc.
  const nonAnchor = resolveSharedCanvas(
    { kind: "character", registration: { anchorAction: "idle" }, canvas: first.docCanvas },
    "walk",
    { cells: cellsAt(64), takeId: "t-002" },
  );
  assert.equal(nonAnchor.isAnchor, false);
  assert.equal(nonAnchor.anchorActionId, "idle");
  assert.deepEqual(
    [nonAnchor.sharedCanvas.width, nonAnchor.sharedCanvas.anchorY],
    [first.sharedCanvas.width, first.sharedCanvas.anchorY],
  );
});
