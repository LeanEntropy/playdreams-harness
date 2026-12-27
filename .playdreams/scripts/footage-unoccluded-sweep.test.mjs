import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  BOARD_BANDS,
  COL_BYTES,
  clusterInstances,
  DARK_MAX,
  distance,
  FOREIGN_MAX,
  MASK_BYTES,
  parseArgs,
  resolveBand,
  scanFrame,
  selectUnoccluded,
} from "./footage-unoccluded-sweep.mjs";
import { skipInPublicClone } from "./lib/dev-repo.fixtures.test.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// --- synthetic frames -------------------------------------------------------------------
// A reference frame in miniature: dark-green backdrop, cream tile faces, each face carrying
// its own 1 px dark outline so abutting faces do not merge into one component.

const BG = [20, 50, 30];
const CREAM = [230, 225, 210];
const INK = [18, 22, 40];

function makeFrame(w, h) {
  const f = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    f[i * 3] = BG[0];
    f[i * 3 + 1] = BG[1];
    f[i * 3 + 2] = BG[2];
  }
  return f;
}

function fillRect(f, w, x, y, rw, rh, rgb) {
  for (let yy = y; yy < y + rh; yy++) {
    for (let xx = x; xx < x + rw; xx++) {
      const o = (yy * w + xx) * 3;
      f[o] = rgb[0];
      f[o + 1] = rgb[1];
      f[o + 2] = rgb[2];
    }
  }
}

/** A cream face with a 1 px ink outline, so it never merges with a neighbour. */
function drawFace(f, w, x, y, fw, fh) {
  fillRect(f, w, x - 1, y - 1, fw + 2, fh + 2, INK);
  fillRect(f, w, x, y, fw, fh, CREAM);
}

/** The 中/白/西/四/五 shape: an ink stroke that ENCLOSES a pocket of cream. */
function drawEnclosedPocket(f, w, x, y, pw, ph) {
  fillRect(f, w, x, y, pw, ph, INK);
  fillRect(f, w, x + 1, y + 1, pw - 2, ph - 2, CREAM);
}

function scan(f, w, h) {
  return scanFrame(f, {
    w,
    y0: 0,
    y1: h,
    label: new Int32Array(w * h),
    stack: new Int32Array(w * h),
  });
}

// --- the occlusion test, criterion by criterion --------------------------------------------

test("NESTING CLAUSE: a glyph whose stroke encloses a pocket of cream is NOT occluded", () => {
  // This is the case that cost the original sweep a cycle and cost the build its five worst
  // faces. 中 白 西 四 五 all draw an enclosed pocket, and an enclosed pocket is a separate
  // cream component. Count it as foreign and the sweep discards exactly the glyphs it exists
  // to recover. Delete the `nested` guard in measureBox() and this assertion goes red.
  const w = 200;
  const h = 300;
  const f = makeFrame(w, h);
  drawFace(f, w, 40, 60, 100, 120);
  drawEnclosedPocket(f, w, 65, 90, 50, 60);

  const recs = scan(f, w, h);
  assert.equal(
    recs.length,
    1,
    "the pocket is below the candidate size gate; only the face qualifies",
  );
  const [face] = recs;
  assert.deepEqual([face.x, face.y, face.w, face.h], [40, 60, 100, 120]);

  // The pocket is 48x58 = 2784 px, 23.2% of the 100x120 bbox. Without the nesting clause this
  // reads as 0.232 foreign — 23x over the limit — and the face is thrown out as occluded.
  assert.equal(face.fg, 0, "an enclosed pocket nests inside the face and is never foreign");
  assert.ok(face.fg <= FOREIGN_MAX, `foreign ${face.fg} must not exceed ${FOREIGN_MAX}`);
  assert.ok(
    face.d <= DARK_MAX,
    `dark ${face.d} must not exceed ${DARK_MAX} (the stroke is the glyph)`,
  );
});

test("FOREIGN CREAM: an overlapping tile's cream IS foreign, and (a) alone cannot see it", () => {
  // A corner occluder leaves an L-shape that still spans both extremes, so the bbox is
  // unchanged and the size criterion passes. Only the foreign-cream count sees the covered
  // quadrant. This is the other half of the clause: deleting the foreign count entirely
  // (rather than just the nesting guard) fails here instead.
  const w = 200;
  const h = 300;
  const f = makeFrame(w, h);
  drawFace(f, w, 40, 60, 100, 120);
  drawFace(f, w, 10, 30, 60, 60); // overlaps the face's top-left corner, 30x30 = 900 px

  const recs = scan(f, w, h);
  assert.equal(recs.length, 1, "the occluder is below the candidate height gate");
  const [face] = recs;
  assert.deepEqual([face.w, face.h], [100, 120], "criterion (a) is blind to a corner occluder");
  assert.ok(
    face.fg > FOREIGN_MAX,
    `foreign ${face.fg} must exceed ${FOREIGN_MAX} and reject the face`,
  );
  assert.equal(face.fg, 0.075, "900 foreign cream px in a 12000 px bbox");
});

test("ABUTTING NEIGHBOURS are not occlusion — the neighbour lies outside this bbox", () => {
  const w = 300;
  const h = 300;
  const f = makeFrame(w, h);
  drawFace(f, w, 40, 60, 100, 120);
  drawFace(f, w, 141, 60, 100, 120); // touching, separated only by the two 1 px outlines

  const recs = scan(f, w, h);
  assert.equal(recs.length, 2);
  for (const r of recs) {
    assert.equal(r.fg, 0, "a neighbour outside the bbox contributes no foreign cream");
    assert.ok(r.d <= DARK_MAX);
  }
});

test("a candidate carries every field the representative citation needs", () => {
  const w = 200;
  const h = 300;
  const f = makeFrame(w, h);
  drawFace(f, w, 40, 60, 100, 120);
  const [r] = scan(f, w, h);
  for (const k of ["x", "y", "w", "h", "n", "d", "fg", "mask", "col"]) {
    assert.ok(k in r, `candidate must carry ${k}`);
  }
  assert.equal(r.mask.length, MASK_BYTES);
  assert.equal(r.col.length, COL_BYTES);
});

// --- eligibility (step 1 + step 2) ----------------------------------------------------------

const rec = (f, over = {}) => ({ f, x: 0, y: 0, w: 100, h: 120, n: 9000, d: 0.01, fg: 0, ...over });

/** One frame's worth of votes, repeated, so the modal size clears MODE_MIN_VOTES. */
function bulk(count, over = {}) {
  return Array.from({ length: count }, (_, i) => rec(i, over));
}

test("the modal face size is per level, and a clipped bbox is rejected by criterion (a)", () => {
  const recs = [...bulk(20), rec(20, { w: 36, h: 120 })];
  const { eligible, fSize } = selectUnoccluded(recs);
  assert.equal(fSize, 1, "a covered tile yields 36x120 where a free one yields 100x120");
  assert.equal(eligible.length, 20);
});

test("criterion (b) rejects an occluder's edge and drop shadow inside the face", () => {
  const recs = [...bulk(20), rec(20, { d: DARK_MAX + 0.001 })];
  const { eligible, fDark, fSize, fFor } = selectUnoccluded(recs);
  assert.deepEqual([fSize, fDark, fFor], [0, 1, 0]);
  assert.equal(eligible.length, 20);
});

test("criterion (c) rejects another tile's cream inside the face", () => {
  const recs = [...bulk(20), rec(20, { fg: FOREIGN_MAX + 0.001 })];
  const { eligible, fDark, fSize, fFor } = selectUnoccluded(recs);
  assert.deepEqual([fSize, fDark, fFor], [0, 0, 1]);
  assert.equal(eligible.length, 20);
});

test("a frame window with too few faces on screen is skipped, not guessed at", () => {
  const { eligible, fSize, fDark, fFor } = selectUnoccluded([rec(0), rec(1)]);
  assert.deepEqual([eligible.length, fSize, fDark, fFor], [0, 0, 0, 0]);
});

test("eligible indices come back in frame order, so the sample stride spans the recording", () => {
  const { eligible } = selectUnoccluded(bulk(20));
  assert.deepEqual(
    eligible,
    [...eligible].sort((a, b) => a - b),
  );
});

// --- clustering ------------------------------------------------------------------------------

function instance(clip, f, seed) {
  const mask = new Uint8Array(MASK_BYTES);
  for (let i = 0; i < MASK_BYTES; i++) mask[i] = (i + seed) % 7 === 0 ? 1 : 0;
  const col = new Uint8Array(COL_BYTES).fill(200 + seed);
  return { clip, f, x: 1, y: 2, w: 100, h: 120, d: 0.01, fg: 0, mask, col };
}

test("distance is zero for identical descriptors and positive for different ones", () => {
  const a = instance("clip1", 0, 1);
  const b = instance("clip1", 1, 1);
  const c = instance("clip1", 2, 3);
  assert.equal(distance(a, b, 0.0016), 0);
  assert.ok(distance(a, c, 0.0016) > 0);
});

test("every representative carries clip, frame, rect, darkFrac and foreignFrac", () => {
  const all = [
    ...Array.from({ length: 10 }, (_, i) => instance("clip1", i, 1)),
    ...Array.from({ length: 8 }, (_, i) => instance("clip2", i, 3)),
    ...Array.from({ length: 2 }, (_, i) => instance("clip1", 100 + i, 5)),
  ];
  const { reps } = clusterInstances(all, {
    join: 0.11,
    wCol: 0.0016,
    minMembers: 6,
    sampleTarget: 6000,
  });
  assert.equal(reps.length, 2, "the 2-member cluster is below minMembers and is dropped");
  for (const r of reps) {
    for (const k of ["clip", "frame", "x", "y", "w", "h", "darkFrac", "foreignFrac"]) {
      assert.ok(k in r, `representative must carry ${k}`);
    }
  }
  assert.deepEqual(
    reps.map((r) => r.count),
    [10, 8],
    "representatives are ordered by cluster size",
  );
});

test("a glyph seen in both clips records both in `clips`", () => {
  const all = [
    ...Array.from({ length: 6 }, (_, i) => instance("clip1", i, 1)),
    ...Array.from({ length: 6 }, (_, i) => instance("clip2", i, 1)),
  ];
  const { reps } = clusterInstances(all, {
    join: 0.11,
    wCol: 0.0016,
    minMembers: 6,
    sampleTarget: 6000,
  });
  assert.equal(reps.length, 1);
  assert.equal(reps[0].clips, "clip1+clip2");
});

// --- CLI ---------------------------------------------------------------------------------------

test("clips are named by ordinal unless --name says otherwise", () => {
  const a = parseArgs(["--clip", "a.mp4", "--clip", "b.mp4"]);
  assert.deepEqual(
    a.clips.map((c) => c.name),
    ["clip1", "clip2"],
  );
  const b = parseArgs(["--clip", "a.mp4", "--name", "android", "--clip", "b.mp4"]);
  assert.deepEqual(
    b.clips.map((c) => c.name),
    ["android", "clip2"],
  );
});

test("--band attaches to the preceding --clip and never floats free", () => {
  const a = parseArgs(["--clip", "a.mp4", "--band", "270:1130", "--clip", "b.mp4"]);
  assert.deepEqual(a.clips[0].band, { y0: 270, y1: 1130, source: "--band" });
  assert.equal(a.clips[1].band, undefined);
  assert.throws(() => parseArgs(["--band", "270:1130", "--clip", "a.mp4"]), /must follow a --clip/);
  assert.throws(() => parseArgs(["--clip", "a.mp4", "--band", "1130"]), /wants <y0>:<y1>/);
  assert.throws(() => parseArgs(["--clip", "a.mp4", "--band", "1130:270"]), /y1 must exceed y0/);
});

test("the CLI fails loudly rather than sweeping with a wrong argument", () => {
  assert.throws(() => parseArgs([]), /at least one --clip/);
  assert.throws(() => parseArgs(["--clip"]), /needs a value/);
  assert.throws(() => parseArgs(["--clip", "a.mp4", "--nope", "1"]), /unknown flag --nope/);
  assert.throws(() => parseArgs(["a.mp4"]), /unexpected argument/);
});

test("the sweep defaults reproduce the recorded run", () => {
  const a = parseArgs(["--clip", "a.mp4"]);
  assert.deepEqual(
    { join: a.join, wCol: a.wCol, minMembers: a.minMembers, sampleTarget: a.sampleTarget },
    { join: 0.11, wCol: 0.0016, minMembers: 6, sampleTarget: 6000 },
  );
});

test("an unknown capture size demands --band instead of guessing a board region", () => {
  assert.deepEqual(resolveBand(576, 1280).y0, BOARD_BANDS["576x1280"].y0);
  assert.deepEqual(resolveBand(720, 1280).y1, BOARD_BANDS["720x1280"].y1);
  assert.throws(() => resolveBand(1080, 1920), /pass --band/);
  const override = { y0: 1, y1: 2, source: "--band" };
  assert.equal(resolveBand(576, 1280, override), override, "an explicit band always wins");
});

// --- the recorded run ----------------------------------------------------------------------------

test("the committed sweep artifact has the shape this script emits", (t) => {
  const p = join(
    REPO_ROOT,
    "harness-dev/reports/2026-08-09-visual-comparison/sweep-representatives.json",
  );
  if (skipInPublicClone(t)) return;
  const { stats, reps } = JSON.parse(readFileSync(p, "utf8"));
  assert.equal(reps.length, 44, "the recorded run found 44 board-scale representatives");
  assert.equal(
    stats.clip1.eligible + stats.clip2.eligible,
    47499,
    "47,499 fully-unoccluded instances — the number the nesting clause is worth",
  );
  for (const r of reps) {
    for (const k of ["clip", "frame", "x", "y", "w", "h", "darkFrac", "foreignFrac"]) {
      assert.ok(k in r, `representative ${r.i} must carry ${k}`);
    }
  }
});
