// THE S4 SUITE: the two layout runs, the comparability rule, the grid join, and screen identity.
//
// EVERY CHECK IS SHOWN FIRING ON THE BAD SHAPE AND PASSING ON THE REPAIRED ONE.
//
// NO ffmpeg, NO video, NO PNG: the child-process runner and the frame loader are both injected, and
// every "frame" below is a synthesized RGBA buffer of the shape `decodePng` returns. What is under
// test is the composer's argv, ordering, arithmetic and refusals — never ffmpeg's behaviour.
//
// THE FIXTURE PROPERTY THE S3 SUITE ALREADY STATES HOLDS HERE TOO: `isVolatileRoot` grades any path
// under `os.tmpdir()` volatile, so a citation resolved from a temp fixture is `unverifiable` and
// never a `pass`. The layout join's `pass` branch is therefore unreachable from a temp fixture, and
// the unit tests assert its `fail` and `unverifiable` branches and say why the third is missing.
//
// THE LAST SECTION IS THE EXCEPTION, and it exists because "pass is unreachable" stopped being a
// property of the fixture and became a property of the TOOL: two parts graded a read with nothing
// of their kind `unverifiable`, so exit 0 could not be reached at all. That section builds its
// fixture on a DURABLE root (`.playdreams/.cache/`) and proves a whole read reaching exit 0, plus
// the four negatives that must still hold.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { LAYOUT_DEFAULTS } from "./footage-reference-layout.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";
import { encodePng } from "./png-codec.mjs";
import { isVolatileRoot } from "./reference-corpus.mjs";
import { uiElementProblems } from "./reference-measurements.mjs";
import { INSTRUMENT_UNBOUNDED } from "./reference-vocabulary.mjs";
import { EXIT, line } from "./verdict.mjs";
import { censusCount, layoutBoxToFrame, screenIdentity } from "./video-read-frame.mjs";
import {
  LAYOUT_STEPS,
  layoutGrid,
  makeLayoutRunners,
  NATIVE_MAX_MEGAPIXELS,
} from "./video-read-layout.mjs";
import {
  comparabilityNotes,
  comparabilityPart,
  countBearingPart,
  countScaleGap,
  layoutJoinPart,
} from "./video-read-layout-verdict.mjs";
import { NO_SUBJECTS } from "./video-read-parts.mjs";
import { VideoReadError } from "./video-read-primitives.mjs";
import { newRecord, saveRecord } from "./video-read-record.mjs";
import { screenIdentityPart } from "./video-read-screen-verdict.mjs";
import { runSteps } from "./video-read-steps.mjs";
import { validateRead } from "./video-read-validate.mjs";

const CLIP = "gameplay";
const SLUG = "native30";
const EXTRACTION = `${CLIP}@native/30.000fps/120x260`;
const CAPTURE = { w: 120, h: 260 };
const probeOf = (o = {}) => ({
  rFrameRate: 30,
  avgFrameRate: 30,
  width: CAPTURE.w,
  height: CAPTURE.h,
  nbFrames: 60,
  durationS: 2,
  ...o,
});

// ── the layout documents ─────────────────────────────────────────────────────
// Analysis 60 wide against a 120-wide capture = 0.5 of capture scale, with 30 rows of bar cropped
// off the top and none off the bottom. The asymmetry is the point: it is what makes the difference
// between a crop-corrected box and a naive one visible rather than a rounding argument.
const ANALYSIS = { w: 60, h: 120 };
const BARS = { top: 30, bottom: 0, left: 0, right: 0 };

const chrome = { id: "s1-c01", type: "static-chrome", box: { x: 0.1, y: 0.05, w: 0.8, h: 0.1 } };
const shelf = (count = null) => ({
  id: "s1-c02",
  type: "tray-shelf",
  box: { x: 0.1, y: 0.5, w: 0.8, h: 0.08 },
  ...(count === null ? {} : { count: { countable: true, count } }),
});
const readoutBox = { id: "s1-c03", type: "readout", box: { x: 0.1, y: 0.75, w: 0.5, h: 0.08 } };

function layoutDoc({ width = ANALYSIS.w, bars = BARS, count = null, capture = CAPTURE } = {}) {
  const scale = width / capture.w;
  return {
    ok: true,
    captureSize: { ...capture },
    analysis: {
      fps: LAYOUT_DEFAULTS.fps,
      frames: 10,
      analysisSize: { w: width, h: Math.round(ANALYSIS.h * (scale / 0.5)) },
      crop: { x: 0, y: bars.top, w: width, h: 100, bars, degenerate: false },
    },
    counts: { screens: 1 },
    screens: [
      {
        id: "s1",
        role: "gameplay",
        components: [chrome, shelf(count), readoutBox],
        absences: [],
      },
    ],
  };
}

const gridOf = (doc, requestedWidth) => layoutGrid(doc, { role: "test", requestedWidth });

function recordWithGrids({ nativeWidth = CAPTURE.w, bars = BARS, counts = [null, null] } = {}) {
  const rec = newRecord({ clipId: CLIP, dir: "d", source: {}, basis: {}, caps: {} });
  rec.grids.layout = gridOf(layoutDoc({ bars, count: counts[0] }), ANALYSIS.w);
  rec.grids.layoutNative = gridOf(
    layoutDoc({ width: CAPTURE.w, bars, count: counts[1] }),
    nativeWidth,
  );
  return rec;
}

// ── the synthesized frames ───────────────────────────────────────────────────

/** `{width,height,data}` — the shape `decodePng` returns, built without a PNG. */
function frameOf(paint, { w = CAPTURE.w, h = CAPTURE.h } = {}) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b] = paint(x, y);
      const i = (y * w + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  return { width: w, height: h, data };
}

/** A vertical gradient (so the whole-frame spread clears the wash test), plus `n` bright bars drawn
 *  inside each named box at its CROP-CORRECTED position. */
function gameplayFrame({ bars = BARS, items = 4, readout = true, wash = false } = {}) {
  const grid = gridOf(layoutDoc({ bars }), ANALYSIS.w);
  const boxes = [];
  const put = (comp, n) => {
    const b = layoutBoxToFrame(comp.box, grid, { width: CAPTURE.w, height: CAPTURE.h });
    boxes.push({ id: comp.id, b, n });
  };
  put(chrome, 3);
  put(shelf(), items);
  if (readout) put(readoutBox, 2);
  return frameOf((x, y) => {
    if (wash) return [40, 44, 40];
    const bg = 30 + Math.round((y / CAPTURE.h) * 40);
    for (const { b, n } of boxes) {
      if (x < b.x || x >= b.x + b.w || y < b.y || y >= b.y + b.h) continue;
      // `n` items across the box interior: a 10px bar every 20px, so the gaps clear the analyser's
      // own `closeRx` bridge at this frame's scale and the runs stay separate.
      const rel = x - b.x - 2;
      if (rel >= 0 && rel < n * 20 && rel % 20 < 10) return [250, 250, 250];
    }
    return [bg, bg, bg];
  });
}

// ── the step layer ───────────────────────────────────────────────────────────

function fixture(tag) {
  const root = makeTempDir(`pd-video-read-layout-${tag}-`);
  const readRoot = path.join(root, "read", CLIP);
  mkdirSync(path.join(readRoot, "frames"), { recursive: true });
  const video = path.join(root, "gameplay.mp4");
  writeFileSync(video, "clip bytes");
  const rec = newRecord({
    clipId: CLIP,
    dir: `read/${CLIP}`,
    source: { path: video, sha256: "deadbeef", bytes: 1024 },
    basis: { fps: 30, width: "native", raw: "0:2", whole: false, spans: [{ startS: 0, endS: 2 }] },
    caps: { maxDurationS: 1800, maxBytes: 4 * 1024 ** 3, maxFrames: 20000 },
  });
  return { root, readRoot, video, rec };
}

const flagOf = (args, name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

function fakeRunner(video, { layout = "ok", onLayout = null } = {}) {
  const calls = [];
  const run = (_bin, argv) => {
    const script = path.basename(argv[0]);
    const args = argv.slice(1);
    calls.push({ script, args });
    if (script === "footage-sweep.mjs") {
      const outDir = flagOf(args, "out-dir");
      mkdirSync(outDir, { recursive: true });
      const m = {
        extraction: EXTRACTION,
        clipId: CLIP,
        sourceVideo: video,
        sourceSha256: createHash("sha256").update(readFileSync(video)).digest("hex"),
        fpsNominal: 30,
        fpsAverage: 30,
        fpsExtraction: 30,
        widthLabel: "native",
        width: CAPTURE.w,
        height: CAPTURE.h,
        frameCount: 2,
        outDir,
        namingPattern: `${CLIP}__${SLUG}__f_%05d.png`,
        ffmpegArgv: [["-y"]],
        frames: [1, 2].map((n) => ({
          frame: n,
          file: `${CLIP}__${SLUG}__f_${String(n).padStart(5, "0")}.png`,
          tS: n / 30,
        })),
      };
      for (const f of m.frames) writeFileSync(path.join(outDir, f.file), `png ${f.frame}`);
      writeFileSync(path.join(outDir, "extraction-manifest.json"), JSON.stringify(m));
      writeFileSync(flagOf(args, "registry"), JSON.stringify({ [m.extraction]: m }));
    } else if (script === "footage-spans.mjs") {
      mkdirSync(flagOf(args, "work"), { recursive: true });
      writeFileSync(
        flagOf(args, "out"),
        JSON.stringify({
          ok: true,
          clipId: CLIP,
          counts: { sceneCuts: 0, spans: 1 },
          spans: [{ id: `${CLIP}-span-01`, startS: 0, endS: 2, ambiguous: false }],
        }),
      );
    } else if (script === "footage-camera.mjs") {
      const doc = JSON.parse(readFileSync(flagOf(args, "analysis"), "utf8"));
      const out = {};
      for (const s of doc.spans) out[s.id] = { regime: "static", shakeOnly: false };
      writeFileSync(flagOf(args, "out"), JSON.stringify(out));
    } else if (script === "footage-reference-layout.mjs") {
      onLayout?.(args);
      mkdirSync(flagOf(args, "work"), { recursive: true });
      const width = Number(flagOf(args, "width"));
      if (layout === "refuse") {
        // The real CLI writes its `--out` file even when it refuses, then exits 1.
        writeFileSync(
          flagOf(args, "out"),
          JSON.stringify({ ok: false, reason: "only 2 analysis frames extracted" }),
        );
        const err = new Error("child exited 1");
        err.status = 1;
        throw err;
      }
      writeFileSync(flagOf(args, "out"), JSON.stringify(layoutDoc({ width, count: 4 })));
    } else throw new Error(`unexpected script ${script}`);
    return "";
  };
  return { calls, run };
}

const layoutCalls = (calls) => calls.filter((c) => c.script === "footage-reference-layout.mjs");

// ── D6a/D6b: the two runs ────────────────────────────────────────────────────

test("the NATIVE re-run goes first, because both --out paths share one screens/ directory", () => {
  assert.deepEqual(LAYOUT_STEPS, ["layoutNative", "layout"]);
  const f = fixture("order");
  const { calls, run } = fakeRunner(f.video);
  runSteps(f.readRoot, f.rec, { run, probe: () => probeOf() });
  const [first, second] = layoutCalls(calls);
  assert.equal(flagOf(first.args, "width"), String(CAPTURE.w), "native first");
  assert.equal(path.basename(flagOf(first.args, "out")), "layout-native.json");
  assert.equal(flagOf(second.args, "width"), String(LAYOUT_DEFAULTS.width));
  assert.equal(path.basename(flagOf(second.args, "out")), "layout.json");
  // `footage-reference-layout.mjs:329-333` deletes every screen-*.png beside its --out before
  // writing its own, and both --out files sit in the read root. The surviving screens/ must belong
  // to layout.json, whose own still.path fields point at it.
  assert.equal(path.dirname(flagOf(first.args, "out")), path.dirname(flagOf(second.args, "out")));
  assert.equal(f.rec.grids.layoutNative.stillsSuperseded, true);
});

test("both --out and both --work paths are inside the read, and each work dir is its own", () => {
  const f = fixture("paths");
  const { calls, run } = fakeRunner(f.video);
  runSteps(f.readRoot, f.rec, { run, probe: () => probeOf() });
  const works = layoutCalls(calls).map((c) => flagOf(c.args, "work"));
  assert.deepEqual(
    works.map((w) => path.basename(w)),
    ["layout-work-native", "layout-work"],
  );
  for (const p of [...works, ...layoutCalls(calls).map((c) => flagOf(c.args, "out"))])
    assert.ok(
      !escapesDir(path.relative(f.readRoot, p)),
      `${p} escaped the read directory ${f.readRoot}`,
    );
});

test("a step never resumes into a dirty work dir — the analyser caches by FILE EXISTENCE", () => {
  const f = fixture("dirty");
  mkdirSync(path.join(f.readRoot, "layout-work", "analysis"), { recursive: true });
  writeFileSync(path.join(f.readRoot, "layout-work", "cfr.mp4"), "a TRUNCATED normalisation");
  let sawStale = null;
  const { run } = fakeRunner(f.video, {
    onLayout: (args) => {
      const w = flagOf(args, "work");
      if (path.basename(w) === "layout-work")
        sawStale = existsSync(path.join(w, "cfr.mp4")) || existsSync(path.join(w, "analysis"));
    },
  });
  runSteps(f.readRoot, f.rec, { run, probe: () => probeOf() });
  assert.equal(
    sawStale,
    false,
    "an interrupted run looks complete to the next one, and a truncated cfr.mp4 is analysed as the whole clip",
  );
});

test("a REFUSING analyser is recorded, not thrown — the sweep is the citation basis, a layout is boxes", () => {
  const f = fixture("refuse");
  const { run } = fakeRunner(f.video, { layout: "refuse" });
  const { printed } = runSteps(f.readRoot, f.rec, { run, probe: () => probeOf() });
  assert.equal(f.rec.steps.sweep.status, "complete", "the run did not die with the layout");
  assert.equal(f.rec.steps.layout.status, "skipped");
  assert.match(f.rec.steps.layout.reason, /only 2 analysis frames extracted/);
  assert.equal(f.rec.grids.layout, null);
  assert.ok(printed.some((l) => /layout: SKIPPED/.test(l)));
  // And with no second scale, no count may be believed.
  assert.equal(comparabilityPart(f.rec).status, "unverifiable");
});

test("the native re-run is SKIPPED over its cost cap, and names the one honest remedy", () => {
  const f = fixture("cap");
  const { calls, run } = fakeRunner(f.video);
  const big = probeOf({ width: 1080, height: 2340, durationS: 600 });
  runSteps(f.readRoot, f.rec, { run, probe: () => big });
  assert.equal(f.rec.steps.layoutNative.status, "skipped");
  assert.match(
    f.rec.steps.layoutNative.reason,
    new RegExp(`over the ${NATIVE_MAX_MEGAPIXELS} Mpx cap`),
  );
  assert.match(f.rec.steps.layoutNative.reason, /a SHORTER clip/);
  assert.match(
    f.rec.steps.layoutNative.reason,
    /no --spans flag/,
    "narrowing the read's spans cannot narrow a run that always analyses the whole video",
  );
  assert.equal(layoutCalls(calls).length, 1, "the expensive run did not spawn");
  assert.equal(f.rec.grids.layoutNative, null);

  // THE ANCHOR: the clip that produced the measured incident still runs under the cap.
  const incident = fixture("cap-incident");
  const r2 = fakeRunner(incident.video);
  runSteps(incident.readRoot, incident.rec, {
    run: r2.run,
    probe: () => probeOf({ width: 1080, height: 2340, durationS: 162 }),
  });
  assert.equal(incident.rec.steps.layoutNative.status, "complete");
});

test("the recorded grid names the scale, the crop and the two OTHER fusion parameters", () => {
  const g = gridOf(layoutDoc(), ANALYSIS.w);
  assert.equal(
    g.analysisScale,
    0.5,
    "analysisSize.w / captureSize.w — layout-diff.mjs's expression",
  );
  assert.equal(g.requestedWidth, ANALYSIS.w);
  assert.deepEqual(g.crop.bars, BARS);
  assert.equal(g.crop.barPixels, 30);
  assert.equal(g.closeRx, LAYOUT_DEFAULTS.closeRx);
  assert.equal(g.activityFrac, LAYOUT_DEFAULTS.activityFrac);
  assert.match(g.timebase, /NOT convertible/);
});

// ── D6b steps 1 and 6: comparability ─────────────────────────────────────────

test("one scale is unverifiable, two scales pass, and a re-run at the WRONG width is a fail", () => {
  const only = newRecord({ clipId: CLIP, dir: "d", source: {}, basis: {}, caps: {} });
  only.grids.layout = gridOf(layoutDoc(), ANALYSIS.w);
  only.steps = { layoutNative: { status: "skipped", reason: "over the cap" } };
  const one = comparabilityPart(only);
  assert.equal(one.status, "unverifiable");
  assert.match(one.reason, /over the cap/);
  assert.match(one.reason, /one measurement of a count is not a count/);

  assert.equal(comparabilityPart(recordWithGrids()).status, "pass");

  const wrong = comparabilityPart(recordWithGrids({ nativeWidth: 300 }));
  assert.equal(wrong.status, "fail");
  assert.match(wrong.detail, /not a NATIVE-scale second channel/);
});

test("two runs disagreeing about the capture size is a fail, not an averaging problem", () => {
  const rec = recordWithGrids();
  rec.grids.layoutNative.captureSize = { w: 720, h: 1558 };
  const v = comparabilityPart(rec);
  assert.equal(v.status, "fail");
  assert.match(v.detail, /cannot describe two different videos/);
});

test("a non-zero crop prints its warning on the verdict, because it moves EVERY coordinate", () => {
  const notes = comparabilityNotes(recordWithGrids());
  assert.ok(notes.some((l) => /\[!\] layout: 30 bar pixel\(s\) cropped/.test(l)));
  assert.ok(notes.some((l) => /normalized against the CROPPED frame/.test(l)));
  assert.ok(notes.some((l) => /closeRx=3 activityFrac=0\.3/.test(l)));
  const clean = comparabilityNotes(
    recordWithGrids({ bars: { top: 0, bottom: 0, left: 0, right: 0 } }),
  );
  assert.equal(clean.filter((l) => /\[!\]/.test(l)).length, 0);
});

// ── D6b steps 2-5: the two-scale count rule ──────────────────────────────────

const counted = (o = {}) => ({
  id: "M-001",
  what: "tray slot count",
  kind: "count",
  value: 4,
  countBearing: true,
  scales: [
    { width: ANALYSIS.w, count: 4 },
    { width: CAPTURE.w, count: 4 },
  ],
  ...o,
});

test("a count that does not declare countBearing has not decided, and is refused", () => {
  const rec = recordWithGrids();
  const v = countBearingPart({ measurements: [counted({ countBearing: undefined })] }, rec);
  assert.equal(v.status, "fail");
  assert.match(v.detail, /does not declare countBearing/);
  assert.equal(
    countBearingPart({ measurements: [counted({ countBearing: false })] }, rec),
    NO_SUBJECTS,
    "declared NOT load-bearing: nothing owed, so this dimension casts no vote",
  );
});

test("ONE MEASUREMENT OF A COUNT IS NOT A COUNT — one scale is unverifiable", () => {
  const v = countBearingPart(
    { measurements: [counted({ scales: [{ width: ANALYSIS.w, count: 4 }] })] },
    recordWithGrids(),
  );
  assert.equal(v.status, "unverifiable");
  assert.match(v.reason, /ONE MEASUREMENT OF A COUNT IS NOT A COUNT/);
});

test("two scales AGREEING is the pass", () => {
  const v = countBearingPart({ measurements: [counted()] }, recordWithGrids());
  assert.equal(v.status, "pass");
  assert.equal(v.checked, 1);
});

test("two scales DISAGREEING is a FAIL — not a tie-break, and the finer reading does not win", () => {
  const m = counted({
    scales: [
      { width: ANALYSIS.w, count: 5 },
      { width: CAPTURE.w, count: 4 },
    ],
  });
  const v = countBearingPart({ measurements: [m] }, recordWithGrids());
  assert.equal(v.status, "fail", "the disagreement IS the finding");
  assert.match(v.detail, /TWO SCALES DISAGREE/);
  assert.match(v.detail, /60px=5 vs 120px=4/);
  assert.equal(v.checked, 0, "neither reading is published");

  // And it becomes a resolution gap in the absence list's own vocabulary (D9).
  const gap = countScaleGap(m, m.scales);
  assert.equal(
    gap.limitKind,
    "resolution",
    "looking harder closes it — new footage is not required",
  );
  assert.equal(gap.disposition, "open");
  assert.match(gap.id, /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);
  assert.match(gap.question, /60px=5, 120px=4/);
});

test("a reading attributed to an instrument nobody ran is refused", () => {
  const v = countBearingPart(
    {
      measurements: [
        counted({
          scales: [
            { width: 240, count: 4 },
            { width: 1080, count: 4 },
          ],
        }),
      ],
    },
    recordWithGrids(),
  );
  assert.equal(v.status, "fail");
  assert.match(v.detail, /against the runs this read actually made/);
});

test("the declared reading is cross-checked against the layout run it names", () => {
  const rec = recordWithGrids({ counts: [4, 4] });
  const docs = new Map([
    [ANALYSIS.w, layoutDoc({ count: 4 })],
    [CAPTURE.w, layoutDoc({ width: CAPTURE.w, count: 4 })],
  ]);
  const ref = { screenId: "s1", componentId: "s1-c02" };
  assert.equal(
    countBearingPart({ measurements: [counted({ layoutRef: ref })] }, rec, docs).status,
    "pass",
  );
  const lying = counted({
    layoutRef: ref,
    scales: [
      { width: ANALYSIS.w, count: 7 },
      { width: CAPTURE.w, count: 7 },
    ],
  });
  const v = countBearingPart({ measurements: [lying] }, rec, docs);
  assert.equal(v.status, "fail", "two entries agreeing with each other and with nothing else");
  assert.match(v.detail, /the record and the layout run it cites disagree/);
});

test("a read that declares no load-bearing count casts NO VOTE — it is not held below pass", () => {
  // NOT a vacuous pass and not an `unverifiable` either: the part contributes nothing, so a read
  // that legitimately measures no counts is free to reach `pass` on the dimensions it DID use.
  // What stops an EMPTY read from passing lives elsewhere — see the validate-assembly tests below.
  assert.equal(countBearingPart({ measurements: [] }, recordWithGrids()), NO_SUBJECTS);
  assert.equal(
    countBearingPart(
      { measurements: [{ id: "M-009", what: "tile width", kind: "layout" }] },
      recordWithGrids(),
    ),
    NO_SUBJECTS,
    "a layout-only read owes no second scale",
  );
});

// ── D6a: the grid join ───────────────────────────────────────────────────────

const cited = (o = {}) => ({
  id: "M-002",
  what: "tray box",
  kind: "ui-element",
  citation: { clip: CLIP, frame: 1, extraction: EXTRACTION, fps: 30 },
  layoutRef: { screenId: "s1", componentId: "s1-c02" },
  ...o,
});

function registryFixture(tag) {
  const f = fixture(tag);
  const { run } = fakeRunner(f.video);
  runSteps(f.readRoot, f.rec, { run, probe: () => probeOf() });
  return {
    ...f,
    resolver: {
      registryPath: path.join(f.readRoot, "extractions.json"),
      readRoot: f.readRoot,
    },
  };
}

test("NO ARITHMETIC CONVERTS ONE GRID TO THE OTHER — a temporal layoutRef is refused", () => {
  const f = registryFixture("cross-grid");
  for (const key of ["atS", "frame", "fps"]) {
    const m = cited({ layoutRef: { screenId: "s1", componentId: "s1-c02", [key]: 12.5 } });
    const v = layoutJoinPart({ measurements: [m] }, layoutDoc(), f.resolver);
    assert.equal(v.status, "fail", `layoutRef.${key} was accepted`);
    assert.match(v.detail, /CFR-resampled and no arithmetic converts/);
  }
});

test("a layoutRef naming a screen or component this read's layout does not hold is a fail", () => {
  const f = registryFixture("unknown-ref");
  const bad = cited({ layoutRef: { screenId: "s1", componentId: "s1-c99" } });
  const v = layoutJoinPart({ measurements: [bad] }, layoutDoc(), f.resolver);
  assert.equal(v.status, "fail");
  assert.match(v.detail, /is not a screen and component of this read's layout\.json/);
});

test("a layout box with NO resolving sweep citation is a fail", () => {
  const f = registryFixture("no-citation");
  const orphan = cited({
    citation: { clip: CLIP, frame: 1, extraction: "nobody@x/1.000fps/1x1", fps: 30 },
  });
  const v = layoutJoinPart({ measurements: [orphan] }, layoutDoc(), f.resolver);
  assert.equal(v.status, "fail");
  assert.match(v.detail, /a layout box with no resolving citation/);
});

test("a resolving layoutRef reaches the citation's own grade — here `unverifiable`, and why", () => {
  const f = registryFixture("join-ok");
  const v = layoutJoinPart({ measurements: [cited()] }, layoutDoc(), f.resolver);
  // The `pass` branch is unreachable from a temp fixture: `isVolatileRoot` grades any path under
  // os.tmpdir() volatile, so this citation is `unverifiable` however correct it is.
  assert.equal(v.status, "unverifiable");
  assert.match(v.reason, /dies with the session|volatile/i);
  assert.equal(
    layoutJoinPart({ measurements: [cited({ layoutRef: undefined })] }, layoutDoc(), f.resolver),
    NO_SUBJECTS,
    "no measurement stands on a box: this dimension has no subjects and casts no vote",
  );
});

// ── D10a: screen identity ────────────────────────────────────────────────────

test("THE LETTERBOX IS ADDED BACK before a layout box touches a sweep frame", () => {
  const grid = gridOf(layoutDoc(), ANALYSIS.w);
  const frame = gameplayFrame();
  const box = layoutBoxToFrame(shelf().box, grid, frame);
  // The crop-corrected y: (30 + 0.5*120)/150 of a 260-high frame.
  assert.equal(box.y, Math.round((90 / 150) * CAPTURE.h));
  const naive = { ...box, y: Math.round(0.5 * CAPTURE.h) };
  assert.notEqual(naive.y, box.y, "the shift the crop makes is real, not rounding");
  assert.equal(censusCount(frame, box, { scale: 2 }).count, 4);
  assert.equal(
    censusCount(frame, naive, { scale: 2 }).count,
    0,
    "the uncorrected box lands on empty background — this is the ~0.046 shift, as a count",
  );
});

const decl = (o = {}) => ({
  screenId: "s1",
  census: [{ componentId: "s1-c02", expect: 4, label: "tray" }],
  readouts: [{ componentId: "s1-c03", reads: "Matches 0" }],
  ...o,
});

const screenOf = () => layoutDoc().screens[0];

test("a declaration that matches the frame passes; a census that does not is refused", () => {
  const grid = gridOf(layoutDoc(), ANALYSIS.w);
  const ok = screenIdentity(gameplayFrame(), decl(), { screen: screenOf(), grid });
  assert.equal(ok.ok, true, JSON.stringify(ok.reasons ?? []));

  const moved = screenIdentity(gameplayFrame({ items: 3 }), decl(), { screen: screenOf(), grid });
  assert.equal(moved.ok, false);
  assert.match(moved.reasons.join(" "), /declares 4 item\(s\) and the cited frame shows 3/);
});

test("a readout declared off a BLANK box is refused — the string was read somewhere else", () => {
  const grid = gridOf(layoutDoc(), ANALYSIS.w);
  const r = screenIdentity(gameplayFrame({ readout: false }), decl(), {
    screen: screenOf(),
    grid,
  });
  assert.equal(r.ok, false);
  assert.match(r.reasons.join(" "), /carries NO ink on it/);
});

test("the census is conjoined with the render-state gate: a full-screen wash is refused", () => {
  const grid = gridOf(layoutDoc(), ANALYSIS.w);
  const r = screenIdentity(gameplayFrame({ wash: true }), decl(), { screen: screenOf(), grid });
  assert.equal(r.ok, false);
  assert.match(r.reasons.join(" "), /not in a normal render state/);
  assert.match(r.reasons.join(" "), /full-screen wash or fade/);
});

test("a screen with no lit band is UNVERIFIABLE — a gate that cannot fail is not a gate", () => {
  const grid = gridOf(layoutDoc(), ANALYSIS.w);
  const screen = { id: "s1", components: [shelf(), readoutBox] };
  const r = screenIdentity(gameplayFrame(), decl(), { screen, grid });
  assert.equal(r.unverifiable, true);
  assert.match(r.reason, /a gate that cannot fail is not one/);
  assert.equal(
    screenIdentity(gameplayFrame(), decl({ litBandComponentId: "s1-c02" }), { screen, grid }).ok,
    true,
    "the declaration may name the band itself",
  );
});

test("a number with NO screen declaration is a FAIL, because the hand-off renders on unverifiable", () => {
  const f = registryFixture("no-decl");
  const rec = f.rec;
  rec.grids.layout = gridOf(layoutDoc(), ANALYSIS.w);
  const v = screenIdentityPart({ measurements: [counted()] }, rec, layoutDoc(), f.resolver);
  assert.equal(v.status, "fail");
  assert.match(v.detail, /emits a number and declares no screen/);
});

test("a declaration whose census band is not in the read's own layout is refused", () => {
  const f = registryFixture("foreign-band");
  f.rec.grids.layout = gridOf(layoutDoc(), ANALYSIS.w);
  const m = counted({ citation: cited().citation, screenDecl: decl({ census: [] }) });
  const v = screenIdentityPart({ measurements: [m] }, f.rec, layoutDoc(), f.resolver);
  assert.equal(v.status, "fail");
  assert.match(v.detail, /owes a non-empty census\[\]/);
});

test("the declaration is checked against the frame's PIXELS, through the part", () => {
  const f = registryFixture("pixels");
  f.rec.grids.layout = gridOf(layoutDoc(), ANALYSIS.w);
  const m = counted({ citation: cited().citation, screenDecl: decl() });
  const good = screenIdentityPart({ measurements: [m] }, f.rec, layoutDoc(), {
    ...f.resolver,
    loadFrame: () => gameplayFrame(),
  });
  assert.equal(good.status, "pass");
  assert.equal(good.checked, 1);

  const wrongFrame = screenIdentityPart({ measurements: [m] }, f.rec, layoutDoc(), {
    ...f.resolver,
    loadFrame: () => gameplayFrame({ items: 2 }),
  });
  assert.equal(wrongFrame.status, "fail");
  assert.match(wrongFrame.detail, /shows 2/);

  const undecodable = screenIdentityPart({ measurements: [m] }, f.rec, layoutDoc(), {
    ...f.resolver,
    loadFrame: () => null,
  });
  assert.equal(
    undecodable.status,
    "unverifiable",
    "a frame nobody could decode is not a wrong frame",
  );
});

// ── the wiring ───────────────────────────────────────────────────────────────

test("validateRead carries all four S4 parts, and a scale disagreement FAILS the whole read", () => {
  const f = registryFixture("wired");
  writeFileSync(path.join(f.readRoot, "layout.json"), JSON.stringify(layoutDoc({ count: 4 })));
  writeFileSync(
    path.join(f.readRoot, "layout-native.json"),
    JSON.stringify(layoutDoc({ width: CAPTURE.w, count: 4 })),
  );
  writeFileSync(
    path.join(f.readRoot, "measurements.json"),
    JSON.stringify({
      schemaVersion: 2,
      measurements: [
        {
          ...counted({
            scales: [
              { width: ANALYSIS.w, count: 5 },
              { width: CAPTURE.w, count: 4 },
            ],
          }),
          citation: cited().citation,
          instrument: { of: "the tray", maximum: "no ceiling", why: "counted" },
          screenDecl: decl(),
        },
      ],
    }),
  );
  writeFileSync(
    path.join(f.readRoot, "spans.json"),
    JSON.stringify({ schemaVersion: 1, spans: [] }),
  );
  f.rec.grids.layout = gridOf(layoutDoc({ count: 4 }), ANALYSIS.w);
  f.rec.grids.layoutNative = gridOf(layoutDoc({ width: CAPTURE.w, count: 4 }), CAPTURE.w);
  saveRecord(f.readRoot, f.rec);

  const { v, printed } = validateRead(f.readRoot);
  assert.equal(
    v.status,
    "fail",
    "an instrument-limited count can never grade unverifiable-and-shipped",
  );
  assert.match(v.detail, /TWO SCALES DISAGREE/);
  assert.ok(
    printed.some((l) => /bar pixel\(s\) cropped/.test(l)),
    "the crop warning prints on the verdict, not inside a part",
  );
});

test("a --work that SYMLINKS out of the read is refused before any child spawns", (t) => {
  const f = fixture("contained");
  const outside = path.join(f.root, "canary");
  mkdirSync(outside, { recursive: true });
  writeFileSync(path.join(outside, "keep.txt"), "not ours");
  try {
    symlinkSync(outside, path.join(f.readRoot, "layout-work"), "junction");
  } catch {
    // Unprivileged symlink creation is unavailable on some Windows boxes; skip rather than fail the
    // suite over a permission the property does not depend on.
    t.skip("cannot create a symlink here");
    return;
  }
  let spawned = 0;
  const runners = makeLayoutRunners(() => {
    spawned++;
  });
  assert.throws(
    () => runners.layout(f.readRoot, f.rec, null),
    (e) => e instanceof VideoReadError && /realpath|OUTSIDE|link redirects/.test(e.message),
  );
  assert.equal(spawned, 0, "the analyser recursively rewrites its --work; the refusal lands first");
  assert.ok(existsSync(path.join(outside, "keep.txt")));
});

// ── the D4 assembly: a VACUOUS dimension, and the exit-0 proof ────────────────
//
// WHY THIS SECTION EXISTS. `countBearingPart` and `layoutJoinPart` used to grade a read that had no
// count and no layout box `unverifiable`, so a read measuring only layout constants could never
// come out better than `[?]` however correctly it was taken — `pass` was effectively unreachable,
// and a top grade nobody reaches is a grade users learn to ignore. Those two parts now return
// `NO_SUBJECTS` and cast no vote (`video-read-parts.mjs`).
//
// THE TENSION THAT HAD TO BE RESOLVED EXPLICITLY: if a vacuous dimension contributes nothing, what
// stops a read with NOTHING IN IT from passing? The parts whose subject is the LEDGER — the
// measurements ledger, the citations, the screen declarations — which are NOT eligible for the
// sentinel and still grade an empty read `unverifiable`. Both halves are asserted below.
//
// AND THE FIXTURE PROBLEM THIS SECTION SOLVES. Every other fixture in this file lives under
// `os.tmpdir()`, which `isVolatileRoot` grades VOLATILE, so its citations can never be better than
// `unverifiable` and a whole-read `pass` is unreachable from one. The pass fixture therefore lives
// under `.playdreams/.cache/` — a durable path by `isVolatileRoot`'s purely lexical test, and one
// the repo already gitignores in full, so a crashed run can leave nothing committable behind.

const REPO_CACHE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".cache");

function durableFixture(tag) {
  mkdirSync(REPO_CACHE, { recursive: true });
  const root = mkdtempSync(path.join(REPO_CACHE, `pd-video-read-${tag}-`));
  return primedFixture(root);
}

/** A fixture root with the steps already run over it — durable or volatile, same shape. */
function primedFixture(root) {
  const readRoot = path.join(root, "read", CLIP);
  mkdirSync(path.join(readRoot, "frames"), { recursive: true });
  const video = path.join(root, "gameplay.mp4");
  writeFileSync(video, "clip bytes");
  const rec = newRecord({
    clipId: CLIP,
    dir: `read/${CLIP}`,
    source: {
      path: video,
      sha256: "deadbeef",
      bytes: 1024,
      // D10b's per-clip provenance intake: every field is required before a number may be emitted.
      resolution: `${CAPTURE.w}x${CAPTURE.h}`,
      aspect: "6:13",
      captureDevice: "desktop screen capture",
      buildType: "shipped",
      exclusions: [],
    },
    basis: { fps: 30, width: "native", raw: "0:2", whole: false, spans: [{ startS: 0, endS: 2 }] },
    caps: { maxDurationS: 1800, maxBytes: 4 * 1024 ** 3, maxFrames: 20000 },
  });
  const { run } = fakeRunner(video);
  runSteps(readRoot, rec, { run, probe: () => probeOf() });
  return { root, readRoot, video, rec };
}

/** The registry entry the fake sweep stamped, so a fixture cites what actually exists. */
const registryEntry = (readRoot) =>
  JSON.parse(readFileSync(path.join(readRoot, "extractions.json"), "utf8"))[EXTRACTION];

const CITATION = { clip: CLIP, frame: 1, extraction: EXTRACTION, fps: 30 };
const EVIDENCE = `frames/${CLIP}__${SLUG}__f_00001.png`;

const layoutConstant = (o = {}) => ({
  id: "M-001",
  what: "tray shelf band width",
  kind: "layout",
  value: 0.8,
  aspect: "6:13",
  resolution: `${CAPTURE.w}x${CAPTURE.h}`,
  citation: { ...CITATION },
  layoutRef: { screenId: "s1", componentId: "s1-c02" },
  instrument: {
    of: "the default-scale layout analyser's own component box",
    maximum: INSTRUMENT_UNBOUNDED,
    why: "a normalized width has no instrument ceiling; the analyser's fusion parameters, not a maximum, are what could have widened it",
  },
  evidenceImage: EVIDENCE,
  screenDecl: decl(),
  ...o,
});

/**
 * A read that measures ONE layout constant and does everything else correctly: both layout runs
 * recorded and comparable, a registered span whose bounds resolve, a real PNG behind the cited
 * frame so the screen declaration can be checked against pixels, and an absence list with no gap.
 * It declares NO count — which is the whole point.
 */
function layoutOnlyRead(f, { measurements = null, gaps = [] } = {}) {
  const m = registryEntry(f.readRoot);
  // The fake sweep writes placeholder bytes; screen identity DECODES the cited frame, so frame 1
  // gets a real PNG of the same synthesized gameplay frame the pixel tests above use.
  writeFileSync(path.join(m.outDir, m.frames[0].file), encodePng(gameplayFrame()));

  writeFileSync(path.join(f.readRoot, "layout.json"), JSON.stringify(layoutDoc({ count: 4 })));
  writeFileSync(
    path.join(f.readRoot, "layout-native.json"),
    JSON.stringify(layoutDoc({ width: CAPTURE.w, count: 4 })),
  );
  f.rec.grids.layout = gridOf(layoutDoc({ count: 4 }), ANALYSIS.w);
  f.rec.grids.layoutNative = gridOf(layoutDoc({ width: CAPTURE.w, count: 4 }), CAPTURE.w);
  saveRecord(f.readRoot, f.rec);

  writeFileSync(
    path.join(f.readRoot, "spans.json"),
    JSON.stringify({
      schemaVersion: 1,
      spans: [
        {
          id: "tray-refill",
          clip: CLIP,
          extraction: EXTRACTION,
          fps: 30,
          what: "the tray refilling after the first match",
          fromFrame: 1,
          toFrame: 2,
          boundaries: { start: "the last tile leaves the tray", end: "the tray reads full again" },
        },
      ],
    }),
  );

  writeFileSync(
    path.join(f.readRoot, "measurements.json"),
    JSON.stringify({ schemaVersion: 2, measurements: measurements ?? [layoutConstant()] }),
  );

  writeFileSync(
    path.join(f.readRoot, "absence-list.json"),
    JSON.stringify({
      sweepFps: 30,
      extraction: EXTRACTION,
      screens: [{ id: "s1", citation: { ...CITATION }, note: "the only screen this clip holds" }],
      gaps,
      families: [
        {
          id: "tray-tile",
          coverageArgument: {
            rule: "a tile must sit in the tray to be tapped, and the clip shows the tray emptied",
            dischargingEvent: "the tray reaching zero at the end of the span",
            citation: { ...CITATION },
          },
        },
      ],
    }),
  );
  return f;
}

/** The proof only means anything if the fixture root is durable, and `isVolatileRoot` is purely
 *  lexical — a checkout under a temp tree cannot host one. Say so rather than assert a lie. */
const skipIfVolatile = (t) => {
  if (!isVolatileRoot(REPO_CACHE)) return false;
  t.skip(`${REPO_CACHE} is itself a volatile root — no durable fixture is available on this box`);
  return true;
};

test("A READ THAT MEASURES ONLY LAYOUT CONSTANTS REACHES EXIT 0", (t) => {
  if (skipIfVolatile(t)) return;
  const f = durableFixture("pass");
  try {
    layoutOnlyRead(f);
    // The byte witness has one reading until it has two: the FIRST validate RECORDS the frame
    // digests and still grades `unverifiable`, because a second channel agreeing with itself on
    // first sight is not corroboration. The pass is the second run, over the recorded witness.
    const first = validateRead(f.readRoot);
    assert.equal(first.v.status, "unverifiable");
    assert.match(first.v.reason, /witnessed for the FIRST time/);

    const { v } = validateRead(f.readRoot);
    t.diagnostic(line("video-read", v));
    assert.equal(v.status, "pass", `expected a pass, got ${v.status}: ${v.reason ?? v.detail}`);
    assert.equal(EXIT[v.status], 0, "exit 0 — the top grade is reachable in practice");
    assert.ok(v.checked > 0 && v.checked === v.of, `${v.checked} of ${v.of}`);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("an EMPTY read is still unverifiable — a vacuous dimension is not a vacuous read", (t) => {
  if (skipIfVolatile(t)) return;
  const f = durableFixture("empty");
  try {
    layoutOnlyRead(f, { measurements: [] });
    validateRead(f.readRoot); // record the witness, so the witness is not what is being asserted
    const { v } = validateRead(f.readRoot);
    assert.equal(
      v.status,
      "unverifiable",
      "extracted, nothing measured yet is a state, not a pass",
    );
    assert.match(v.reason, /extracted, nothing measured yet/);
    // And the reason is the LEDGER's, never the two vacuous dimensions' — those cast no vote.
    assert.doesNotMatch(v.reason, /countBearing/);
    assert.doesNotMatch(v.reason, /stands on a layout box/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("a VOLATILE root is unverifiable however correct the read is", () => {
  const f = primedFixture(makeTempDir("pd-video-read-volatile-"));
  layoutOnlyRead(f);
  validateRead(f.readRoot);
  const { v } = validateRead(f.readRoot);
  assert.equal(v.status, "unverifiable");
  assert.match(v.reason, /dies with the session|volatile/i);
});

test("an OPEN GAP holds an otherwise-perfect read below pass", (t) => {
  if (skipIfVolatile(t)) return;
  const f = durableFixture("open-gap");
  try {
    layoutOnlyRead(f, {
      gaps: [
        {
          id: "tray-capacity-offscreen",
          question: "How many slots does the tray hold when it is full?",
          limitKind: "coverage",
          remedy: "supply footage that holds the tray at capacity",
          disposition: "open",
          loadBearing: false,
          notLoadBearingBecause: "no measurement in this read stands on the tray capacity",
        },
      ],
    });
    validateRead(f.readRoot);
    const { v } = validateRead(f.readRoot);
    assert.equal(v.status, "unverifiable", "one open gap can never coexist with a pass (D4)");
    assert.match(v.reason, /tray-capacity-offscreen/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("a TWO-SCALE DISAGREEMENT fails a read that is otherwise perfect", (t) => {
  if (skipIfVolatile(t)) return;
  const f = durableFixture("disagree");
  try {
    layoutOnlyRead(f, {
      measurements: [
        layoutConstant(),
        {
          ...counted({
            scales: [
              { width: ANALYSIS.w, count: 5 },
              { width: CAPTURE.w, count: 4 },
            ],
          }),
          id: "M-002",
          citation: { ...CITATION },
          instrument: {
            of: "the visible tray region",
            maximum: INSTRUMENT_UNBOUNDED,
            why: "a longer tray would have raised the count",
          },
          evidenceImage: EVIDENCE,
          screenDecl: decl(),
        },
      ],
    });
    validateRead(f.readRoot);
    const { v } = validateRead(f.readRoot);
    assert.equal(v.status, "fail");
    assert.match(v.detail, /TWO SCALES DISAGREE/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

// ── FIX 2: `kind: "ui-element"` in a read ledger ─────────────────────────────
//
// THE COLLISION THIS PROVES IS GONE. `uiElementProblems` requires `m.screen` to be a non-empty
// STRING — the screens-flowchart inventory id, a rule the reference lane reads and one that
// predates this tool — while D10a requires the screen DECLARATION to be an object. On one key those
// two refuse each other, so `kind: "ui-element"` was unusable in a read ledger, contained only by a
// sentence in the skill telling authors not to try. The declaration moved to `screenDecl`, so one
// record now satisfies both rules at once.

const uiElement = (o = {}) => ({
  id: "M-003",
  what: "tray shelf box",
  kind: "ui-element",
  screen: "s1", // the STRING uiElementProblems wants: which screen this element is on
  element: "tray shelf",
  role: "container",
  box: { x: 12, y: 130, w: 96, h: 21 },
  resolution: `${CAPTURE.w}x${CAPTURE.h}`,
  citation: { ...CITATION },
  layoutRef: { screenId: "s1", componentId: "s1-c02" },
  evidenceImage: EVIDENCE,
  screenDecl: decl(), // the OBJECT D10a wants: what the cited frame must show
  ...o,
});

test("a `ui-element` record satisfies BOTH uiElementProblems and screenIdentityPart", () => {
  const el = uiElement();
  assert.deepEqual(
    uiElementProblems(el, "measurements[M-003]"),
    [],
    "the shared ui-element rule, untouched, still accepts the record",
  );
  const v = screenIdentityPart({ measurements: [el] }, recordWithGrids(), layoutDoc(), {
    loadFrame: () => gameplayFrame(),
    resolveCitationOverride: null,
    extractions: { [EXTRACTION]: null },
  });
  // The citation cannot RESOLVE in this unit fixture (no registry on disk), so the part's own
  // answer is `unverifiable`. What matters is WHICH refusal is absent: the declaration was read,
  // not rejected for being an object.
  assert.doesNotMatch(String(v.reason ?? v.detail ?? ""), /declares no screen/);
  assert.doesNotMatch(String(v.reason ?? v.detail ?? ""), /owes a non-empty census/);
});

test("the SAME `ui-element` record validates and reaches exit 0 in a whole read", (t) => {
  if (skipIfVolatile(t)) return;
  const f = durableFixture("ui-element");
  try {
    layoutOnlyRead(f, { measurements: [uiElement({ id: "M-001" })] });
    validateRead(f.readRoot);
    const { v } = validateRead(f.readRoot);
    assert.equal(v.status, "pass", `expected a pass, got ${v.status}: ${v.reason ?? v.detail}`);
    assert.equal(EXIT[v.status], 0);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
