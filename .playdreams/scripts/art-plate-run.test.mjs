import assert from "node:assert/strict";
import { openSync, closeSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { decideBand, parseArgs, readBand, run, runPlate } from "./art-plate-run.mjs";
import { diagnoseHoles } from "./art-plate.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng } from "./png-codec.mjs";

const W = 4;
const H = 4;
const RIGHTS = { rights: "owner", declaredBy: "test", source: "synthetic" };

function work() {
  return makeTempDir("art-plate-");
}

// Synthetic clip: a green backdrop, an occluder that MOVES in state A, and a
// different, permanently still occluder in state B — the exact situation the
// module exists for.
function synthClip(dir) {
  const bg = [30, 90, 40];
  const frames = [];
  const push = (paint) => {
    const f = Buffer.alloc(W * H * 3);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const c = paint(x, y) ?? bg;
        const o = (y * W + x) * 3;
        f[o] = c[0];
        f[o + 1] = c[1];
        f[o + 2] = c[2];
      }
    frames.push(f);
  };
  // state A frames 0..5: a white bar sweeping row 1, plus STILL chrome at row 0
  for (let i = 0; i < 6; i++)
    push((x, y) => {
      if (y === 0) return [250, 250, 250]; // permanent chrome (state A only)
      if (y === 1 && x === i % W) return [255, 0, 0]; // transient occluder
      return null;
    });
  // state B frames 6..11: no chrome at row 0, a STILL bright panel at row 3, and
  // one pixel (0,0) covered in BOTH states — the only truly unrecoverable one.
  for (let i = 0; i < 6; i++)
    push((x, y) => {
      if (y === 3) return [230, 230, 250]; // permanent chrome (state B only)
      if (y === 0 && x === 0) return [180, 200, 255]; // covered in state B too
      if (y === 2 && x === i % W) return [255, 0, 255]; // transient occluder
      return null;
    });
  const raw = join(dir, "clip.raw");
  writeFileSync(raw, Buffer.concat(frames));
  return raw;
}

test("parseArgs demands a spec and rejects anything it does not know", () => {
  assert.deepEqual(parseArgs(["--spec", "s.json"]), { spec: "s.json" });
  assert.deepEqual(parseArgs(["--spec", "s.json", "--band", "16"]), { spec: "s.json", band: 16 });
  assert.throws(() => parseArgs([]), /need --spec/);
  assert.throws(() => parseArgs(["--nope", "1"]), /unknown flag/);
  assert.throws(() => parseArgs(["--spec"]), /needs a value/);
  assert.throws(() => parseArgs(["spec.json"]), /unexpected argument/);
});

test("readBand pulls exactly the requested rows of the requested frame", () => {
  const dir = work();
  const raw = join(dir, "r.raw");
  const buf = Buffer.alloc(2 * H * W * 3);
  buf[(1 * H * W + 2 * W + 1) * 3] = 77; // frame 1, row 2, x 1, red
  writeFileSync(raw, buf);
  const fd = openSync(raw, "r");
  const band = readBand(fd, 1, 2, 1, W, H);
  closeSync(fd);
  assert.equal(band.length, W * 3);
  assert.equal(band[3], 77);
});

test("decideBand marks an unrecoverable pixel transparent and carries no colour", () => {
  // pixel 0: both candidates far brighter than the backdrop -> hole
  // pixel 1: the two states agree -> corroborated, and it sets the ceiling
  // pixel 2: they disagree but the darker candidate is backdrop-dark -> recovered
  const statsA = {
    median: Uint8Array.from([200, 200, 200, 40, 90, 50, 38, 88, 48]),
    range: new Uint8Array(3),
  };
  const statsB = {
    median: Uint8Array.from([240, 240, 240, 41, 89, 51, 210, 210, 210]),
    range: new Uint8Array(3),
  };
  const b = decideBand(statsA, statsB, 3, {});
  assert.equal(b.counts.corroborated, 1);
  assert.equal(b.counts.conflict, 1);
  assert.equal(b.counts["a-only"], 1);
  assert.equal(b.alpha[0], 0, "the hole must be transparent");
  assert.deepEqual([b.rgb[0], b.rgb[1], b.rgb[2]], [0, 0, 0], "and carry no invented colour");
  assert.equal(b.alpha[1], 255);
  assert.equal(b.alpha[2], 255);
  assert.deepEqual([b.rgb[6], b.rgb[7], b.rgb[8]], [38, 88, 48]);
});

test("end to end: each state's chrome is recovered from the OTHER state", () => {
  const dir = work();
  const raw = synthClip(dir);
  const r = runPlate({
    label: "plate",
    element: "backdrop",
    raw,
    out: dir,
    width: W,
    height: H,
    statesA: [0, 1, 2, 3, 4, 5],
    statesB: [6, 7, 8, 9, 10, 11],
    rights: RIGHTS,
    sourceVideo: "synthetic",
    screenState: "test",
    sourceFrames: { a: 6, b: 6 },
    toneGain: [1, 1, 1],
    rejectDilation: 0,
    bandRows: 2,
    note: "t",
  });
  const read = (f) => {
    const png = decodePng(readFileSync(join(dir, f)));
    return (x, y) => [...png.data.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)];
  };
  const strict = read(r.files.plate);
  const recovered = read(r.files.recovered);
  // Single-witness recoveries: present in .recovered, and DELIBERATELY absent from
  // the shipping plate — absent in all four channels, not just alpha.
  assert.deepEqual(recovered(1, 0).slice(0, 3), [30, 90, 40], "A's chrome recovered from B");
  assert.deepEqual(recovered(1, 3).slice(0, 3), [30, 90, 40], "B's chrome recovered from A");
  assert.deepEqual(strict(1, 0), [0, 0, 0, 0], "single-witness is zeroed in the strict plate");
  assert.deepEqual(strict(1, 3), [0, 0, 0, 0]);
  // (0,0) is covered in BOTH states — the one pixel nothing can recover, so it is
  // a zeroed hole even in the permissive file.
  assert.deepEqual(recovered(0, 0), [0, 0, 0, 0], "covered in both states must stay a hole");
  assert.deepEqual(strict(0, 0), [0, 0, 0, 0]);
  // corroborated rows survive into both files
  for (const at of [strict, recovered]) {
    assert.deepEqual(at(0, 1).slice(0, 3), [30, 90, 40]);
    assert.equal(at(0, 1)[3], 255);
    assert.deepEqual(at(0, 2).slice(0, 3), [30, 90, 40]);
  }
  assert.equal(r.coverage.counts.conflict, 1, "exactly one pixel is unrecoverable");
  assert.ok(r.coverage.coverageFraction > 0.9 && r.coverage.coverageFraction < 1);
});

test("the run emits the mask, the sidecar and a resumable checkpoint", () => {
  const dir = work();
  const raw = synthClip(dir);
  runPlate({
    label: "plate",
    element: "backdrop",
    raw,
    out: dir,
    width: W,
    height: H,
    statesA: [0, 1, 2, 3, 4, 5],
    statesB: [6, 7, 8, 9, 10, 11],
    rights: RIGHTS,
    sourceVideo: "synthetic",
    screenState: "test",
    sourceFrames: { a: 6, b: 6 },
    toneGain: [1, 1, 1],
    rejectDilation: 0,
    bandRows: 2,
  });
  const side = JSON.parse(readFileSync(join(dir, "plate.json"), "utf8"));
  assert.equal(side.coverageMask.file, "plate.coverage.png");
  assert.equal(side.coverage.totalPixels, W * H);
  assert.equal(side.rights.rights, "owner");
  assert.ok(Array.isArray(side.unrecoverableBands));
  const ck = JSON.parse(readFileSync(join(dir, "plate.progress.json"), "utf8"));
  assert.equal(ck.rowsDone, H);
  const mask = decodePng(readFileSync(join(dir, "plate.coverage.png")));
  assert.equal(mask.width, W);
  assert.equal(mask.data[3], 255, "the mask itself is fully opaque — it is a report, not art");
});

test("the SHIPPING plate is the strict one, and the permissive one is a separate file", () => {
  const dir = work();
  const raw = synthClip(dir);
  const r = runPlate({
    label: "plate",
    element: "backdrop",
    raw,
    out: dir,
    width: W,
    height: H,
    statesA: [0, 1, 2, 3, 4, 5],
    statesB: [6, 7, 8, 9, 10, 11],
    rights: RIGHTS,
    sourceVideo: "synthetic",
    screenState: "test",
    sourceFrames: { a: 6, b: 6 },
    toneGain: [1, 1, 1],
    rejectDilation: 0,
    bandRows: 2,
  });
  const opaque = (f) => {
    const png = decodePng(readFileSync(join(dir, f)));
    let n = 0;
    for (let p = 0; p < W * H; p++) if (png.data[p * 4 + 3] === 255) n++;
    return n;
  };
  const strict = opaque(r.files.plate);
  const loose = opaque(r.files.recovered);
  assert.equal(strict, r.coverage.counts.corroborated, "default file = corroborated only");
  assert.ok(loose > strict, "the .recovered file keeps more, so it must be a DIFFERENT file");
  assert.equal(opaque(r.files.rawMedian), W * H, "the diagnostic is fully opaque");
  assert.match(r.files.rawMedian, /raw-median/, "and is named so it cannot pass as an asset");
});

test("the sidecar leads with corroboration and demotes coverage to a diagnostic", () => {
  const dir = work();
  const raw = synthClip(dir);
  const r = runPlate({
    label: "plate",
    element: "backdrop",
    raw,
    out: dir,
    width: W,
    height: H,
    statesA: [0, 1, 2, 3, 4, 5],
    statesB: [6, 7, 8, 9, 10, 11],
    rights: RIGHTS,
    sourceVideo: "synthetic",
    screenState: "test",
    sourceFrames: { a: 6, b: 6 },
    toneGain: [1, 1, 1],
    rejectDilation: 0,
    bandRows: 2,
  });
  const side = JSON.parse(readFileSync(join(dir, "plate.json"), "utf8"));
  assert.equal(side.headline.metric, "corroboratedFraction");
  assert.equal(side.headline.value, r.coverage.corroboratedFraction);
  assert.match(side.coverageIsDiagnostic, /OVERSTATES/);
  assert.match(side.outputs.rawMedian, /NOT AN ASSET/);
  assert.ok(side.holeDiagnosis.notCorroborated >= side.holeDiagnosis.staticInBoth);
});

test("holeDiagnosis separates static furniture from a pixel that merely moved", () => {
  const classes = Uint8Array.from([0, 1, 3, 2]);
  const still = Uint8Array.from([0, 0, 0, 99]);
  const moved = Uint8Array.from([0, 99, 0, 99]);
  const d = diagnoseHoles(classes, still, moved, 4);
  assert.equal(d.notCorroborated, 3, "the corroborated pixel is not a hole");
  assert.equal(d.staticInBoth, 1, "only the pixel static in BOTH is true furniture");
  assert.equal(d.movedInBoth, 1);
});

test("dilation is ON by default and its cost is recorded, not hidden", () => {
  const dir = work();
  const raw = synthClip(dir);
  const base = {
    label: "plate",
    element: "backdrop",
    raw,
    out: dir,
    width: W,
    height: H,
    statesA: [0, 1, 2, 3, 4, 5],
    statesB: [6, 7, 8, 9, 10, 11],
    rights: RIGHTS,
    sourceVideo: "synthetic",
    screenState: "test",
    sourceFrames: { a: 6, b: 6 },
    toneGain: [1, 1, 1],
    bandRows: 2,
  };
  const undilated = runPlate({ ...base, rejectDilation: 0 });
  const dilated = runPlate({ ...base, rejectDilation: 1 });
  const side = JSON.parse(readFileSync(join(dir, "plate.json"), "utf8"));
  assert.equal(side.rejectDilation.radiusPx, 1);
  assert.ok(
    side.rejectDilation.opaqueAfterDilation < side.rejectDilation.opaqueBeforeDilation,
    "growing the rejected set must cost real background, and the cost must be reported",
  );
  assert.equal(
    side.rejectDilation.backgroundSpent,
    side.rejectDilation.opaqueBeforeDilation - side.rejectDilation.opaqueAfterDilation,
  );
  assert.equal(
    side.headline.value,
    +(side.rejectDilation.opaqueAfterDilation / (W * H)).toFixed(6),
    "the headline must report what SHIPPED, not the pre-dilation count",
  );
  assert.ok(dilated.coverage.corroboratedFraction === undilated.coverage.corroboratedFraction);
});

test("no rights declaration means no extraction", () => {
  const dir = work();
  const spec = join(dir, "spec.json");
  writeFileSync(spec, JSON.stringify({ label: "x", raw: "nope.raw", out: dir }));
  assert.equal(run(["--spec", spec]), 2);
});
