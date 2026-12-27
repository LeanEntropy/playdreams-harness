import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { cropFrame, edgeBarBox, estimateTranslation } from "./footage-pixels.mjs";
import {
  ANALYSIS_FPS,
  analyzeFootage,
  candidateSpans,
  cfrNormalizeArgs,
  DEFAULTS,
  mediaInfoArgs,
  motionChangePoints,
  motionSeries,
  parseMediaInfo,
  parseSceneCuts,
  qualifiedSpanId,
  sceneScoreArgs,
  selectSpans,
  spanCollisionProblems,
  spanIdCollisions,
  validateSpans,
} from "./footage-spans.mjs";

const THIS_FILE = fileURLToPath(import.meta.url); // a path that certainly exists

// ── ffmpeg argv shape (asserted, never spawned) ─────────────────────────────

test("ffmpeg argv is an ARRAY with the video passed verbatim (paths with spaces survive)", () => {
  const video = "C:\\My Videos\\ref clip.mp4";
  assert.deepEqual(mediaInfoArgs(video), ["-hide_banner", "-i", video, "-f", "null", "-"]);
  assert.ok(cfrNormalizeArgs({ video, out: "o.mp4", fps: 5 }).includes(video));
  assert.ok(cfrNormalizeArgs({ video, out: "o.mp4", fps: 5 }).join(" ").includes("fps=5"));
  assert.ok(cfrNormalizeArgs({ video, out: "o.mp4", fps: 5 }).includes("cfr"));
  const scene = sceneScoreArgs({ video, threshold: 0.4 });
  assert.ok(scene.some((a) => a.includes("gt(scene,0.4)")));
  assert.ok(scene.some((a) => a.includes("metadata=print")));
});

// ── ffmpeg output parsing (fixture text, never a live process) ──────────────

const BANNER = `ffmpeg version 7.1
Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'ref.mp4':
  Duration: 00:02:07.43, start: 0.000000, bitrate: 4211 kb/s
  Stream #0:0[0x1](und): Video: h264 (High), yuv420p(tv, bt709), 1080x1920, 4085 kb/s, 30 fps, 30 tbr, 15360 tbn
`;

test("parseMediaInfo reads duration, fps and dimensions off the banner", () => {
  const i = parseMediaInfo(BANNER);
  assert.equal(Math.round(i.durationS * 100) / 100, 127.43);
  assert.equal(i.fps, 30);
  assert.equal(i.width, 1080);
  assert.equal(i.height, 1920);
});

test("a field ffmpeg did not print comes back null — never a plausible default", () => {
  const i = parseMediaInfo("ffmpeg version 7.1\nnothing useful here\n");
  assert.deepEqual([i.durationS, i.fps, i.width, i.height], [null, null, null, null]);
});

test("parseSceneCuts pairs frame lines with scores and drops an orphan score", () => {
  const cuts = parseSceneCuts(
    [
      "frame:12   pts:400     pts_time:13.3467",
      "lavfi.scene_score=0.612000",
      "frame:97   pts:3234    pts_time:107.8",
      "lavfi.scene_score=0.401000",
      "lavfi.scene_score=0.999000", // no frame line — must not attach to frame 97
    ].join("\n"),
  );
  assert.equal(cuts.length, 2);
  assert.deepEqual(
    cuts.map((c) => c.frame),
    [12, 97],
  );
  assert.equal(cuts[0].strength, 0.612);
  assert.ok(cuts.every((c) => c.kind === "scene-cut"));
});

// ── the generalized letterbox / pillarbox crop ──────────────────────────────

const W = 24;
const H = 12;
const tex = (x, y) => 128 + 90 * Math.sin(x * 0.35) * Math.cos(y * 0.27);
function frameOf(sample, w = W, h = H) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = sample(x, y);
      data[i + 3] = 255;
    }
  return { width: w, height: h, data };
}
// White pillarbox: 3 constant WHITE columns each side, live content between them.
const pillarboxed = (n = 4) =>
  Array.from({ length: n }, (_, k) =>
    frameOf((x, y) => (x < 3 || x >= W - 3 ? 255 : tex(x + k, y))),
  );
// Classic black letterbox: 2 constant BLACK rows top and bottom.
const letterboxed = (n = 4) =>
  Array.from({ length: n }, (_, k) => frameOf((x, y) => (y < 2 || y >= H - 2 ? 0 : tex(x + k, y))));

test("the generalized crop catches a WHITE pillarbox (not just a black letterbox)", () => {
  const box = edgeBarBox(pillarboxed());
  assert.deepEqual({ x: box.x, y: box.y, w: box.w, h: box.h }, { x: 3, y: 0, w: W - 6, h: H });
  assert.deepEqual(box.bars, { top: 0, bottom: 0, left: 3, right: 3 });
  assert.equal(box.degenerate, false);
});

test("the generalized crop still catches a black letterbox", () => {
  const box = edgeBarBox(letterboxed());
  assert.deepEqual({ x: box.x, y: box.y, w: box.w, h: box.h }, { x: 0, y: 2, w: W, h: H - 4 });
});

test("a wholly uniform clip is DEGENERATE, never an empty crop box", () => {
  const box = edgeBarBox(Array.from({ length: 3 }, () => frameOf(() => 200)));
  assert.equal(box.degenerate, true);
  assert.deepEqual({ w: box.w, h: box.h }, { w: W, h: H });
});

test("cropping removes the bars and the content survives intact", () => {
  const frames = pillarboxed();
  const box = edgeBarBox(frames);
  const cropped = frames.map((f) => cropFrame(f, box));
  assert.equal(cropped[0].width, W - 6);
  // The content still translates by the same amount after the crop.
  const e = estimateTranslation(
    cropped[0],
    cropped[1],
    { x: 2, y: 2, w: 12, h: 8 },
    { maxShift: 3 },
  );
  assert.equal(e.dx, -1);
  assert.equal(e.decided, true);
});

// ── motion-regime change points ─────────────────────────────────────────────

test("motionChangePoints finds the step where the clip starts moving", () => {
  const still = Array.from({ length: 5 }, () => frameOf((x, y) => tex(x, y)));
  const moving = Array.from({ length: 5 }, (_, k) => frameOf((x, y) => tex(x + 4 * k, y)));
  const series = motionSeries([...still, ...moving], { fps: ANALYSIS_FPS });
  const pts = motionChangePoints(series);
  assert.ok(pts.length >= 1, JSON.stringify(series));
  assert.ok(pts.every((p) => p.kind === "motion-change" && p.strength > 0));
});

test("a clip with no motion step produces no change points", () => {
  const still = Array.from({ length: 10 }, () => frameOf((x, y) => tex(x, y)));
  assert.deepEqual(motionChangePoints(motionSeries(still)), []);
});

// ── candidate spans, validation, and the user-validation step ───────────────

test("candidateSpans cuts a monotonic, non-overlapping, gap-free timeline", () => {
  const { spans } = candidateSpans({
    durationS: 30,
    boundaries: [
      { atS: 10, strength: 0.9, kind: "scene-cut" },
      { atS: 20, strength: 0.8, kind: "motion-change" },
    ],
  });
  assert.deepEqual(
    spans.map((s) => [s.startS, s.endS]),
    [
      [0, 10],
      [10, 20],
      [20, 30],
    ],
  );
  assert.deepEqual(
    spans.map((s) => s.id),
    ["span-01", "span-02", "span-03"],
  );
  assert.equal(validateSpans(spans, { durationS: 30 }).ok, true);
});

test("boundaries closer than minSpanS merge and the STRONGER one wins", () => {
  const { spans } = candidateSpans({
    durationS: 30,
    minSpanS: 3,
    boundaries: [
      { atS: 10, strength: 0.4, kind: "motion-change" },
      { atS: 11, strength: 0.95, kind: "scene-cut" },
    ],
  });
  assert.equal(spans.length, 2);
  assert.equal(spans[1].startS, 11);
  assert.equal(spans[1].openedBy, "scene-cut");
});

test("a weak opening boundary marks the span AMBIGUOUS", () => {
  const { spans } = candidateSpans({
    durationS: 30,
    boundaries: [{ atS: 10, strength: 0.2, kind: "motion-change" }],
  });
  assert.equal(spans[1].ambiguous, true);
  assert.equal(spans[0].ambiguous, false); // the clip start is never ambiguous
  assert.ok(DEFAULTS.ambiguousBelow > 0.2);
});

test("validateSpans reports every violation, not the first", () => {
  const bad = [
    { id: "span-01", startS: 0, endS: 10 },
    { id: "span-01", startS: 5, endS: 4 }, // duplicate id, overlap, inverted
    { id: "span-03", startS: 6, endS: 99 }, // past the clip
  ];
  const v = validateSpans(bad, { durationS: 30 });
  assert.equal(v.ok, false);
  const joined = v.errors.join(" | ");
  for (const re of [/duplicate span id/, /must be > startS/, /overlaps/, /runs past the clip/])
    assert.match(joined, re);
});

test("selectSpans refuses an unknown id and refuses an EMPTY selection", () => {
  const spans = [
    { id: "span-01", startS: 0, endS: 5 },
    { id: "span-02", startS: 5, endS: 9 },
  ];
  const bad = selectSpans(spans, ["span-09"]);
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0], /unknown span id/);
  const none = selectSpans(spans, []);
  assert.equal(none.ok, false);
  assert.match(none.errors[0], /unvalidated span set/);
  const ok = selectSpans(spans, ["span-02", "span-02"]);
  assert.equal(ok.ok, true);
  assert.deepEqual(
    ok.selected.map((s) => s.id),
    ["span-02"],
  );
  assert.deepEqual(
    ok.dropped.map((s) => s.id),
    ["span-01"],
  );
});

// ── analyzeFootage: injected ffmpeg, no process ever spawned ────────────────

test("analyzeFootage runs on injected ffmpeg output and returns COMPACT json only", () => {
  const calls = [];
  const res = analyzeFootage({
    video: THIS_FILE,
    preflight: { ok: true, bin: "ffmpeg" },
    runFfmpeg: (args) => {
      calls.push(args);
      return args.includes("-filter_complex")
        ? "frame:60 pts:1 pts_time:12.0\nlavfi.scene_score=0.75\n"
        : BANNER;
    },
    decodeFrames: () => Array.from({ length: 4 }, () => frameOf((x, y) => tex(x, y))),
  });
  assert.equal(res.ok, true);
  assert.equal(calls.length, 2); // exactly one banner read + one scene pass
  assert.equal(res.counts.sceneCuts, 1);
  assert.equal(res.spans.length, 2);
  assert.equal(res.validated, false); // never pre-validated: the user selects the span set
  assert.equal(res.crop.degenerate, false);
  assert.ok(!JSON.stringify(res).includes("data"), "no pixel payload may reach the caller");
});

test("analyzeFootage refuses without ffmpeg, on a missing file, and on an unreadable clip", () => {
  assert.equal(
    analyzeFootage({
      video: THIS_FILE,
      preflight: { ok: false, reason: "no ffmpeg", hint: "install it" },
    }).ok,
    false,
  );
  const missing = analyzeFootage({
    video: "no-such-file.mp4",
    preflight: { ok: true, bin: "ffmpeg" },
  });
  assert.match(missing.reason, /video not found/);
  const unreadable = analyzeFootage({
    video: THIS_FILE,
    preflight: { ok: true, bin: "ffmpeg" },
    runFfmpeg: () => "ffmpeg version 7.1\n",
  });
  assert.equal(unreadable.ok, false);
  assert.match(unreadable.reason, /no duration/);
});

// ── clip-qualified candidate ids ─────────────────────────────────────────────

test("qualifiedSpanId prefixes the clip, and is BYTE-IDENTICAL to the old id without one", () => {
  assert.equal(qualifiedSpanId("clip-02", 1), "clip-02-span-01");
  assert.equal(qualifiedSpanId("clip-02", 12), "clip-02-span-12");
  assert.equal(
    qualifiedSpanId(undefined, 1),
    "span-01",
    "no clip id: nothing already stamped moves",
  );
  assert.equal(qualifiedSpanId(null, 7), "span-07");
});

test("candidateSpans qualifies every id when given a clipId, and does not when not", () => {
  const args = { durationS: 20, boundaries: [{ atS: 8, strength: 0.9, kind: "scene-cut" }] };
  const bare = candidateSpans(args).spans.map((s) => s.id);
  assert.deepEqual(bare, ["span-01", "span-02"], "the legacy shape is preserved exactly");
  const qualified = candidateSpans({ ...args, clipId: "clip-03" }).spans.map((s) => s.id);
  assert.deepEqual(qualified, ["clip-03-span-01", "clip-03-span-02"]);
});

// FIRES: this is the corpus the harness produced before the fix — four clips, ids restarting at
// span-01 in each, so `span-01` names four different stretches of footage while every citation of
// it reads as exact.
test("spanIdCollisions catches ids reused across clips, and clip-qualified ids clear it", () => {
  const unqualified = ["clip-01", "clip-02", "clip-03"].map((clipId) => ({
    clipId,
    spans: candidateSpans({
      durationS: 20,
      boundaries: [{ atS: 8, strength: 0.9, kind: "scene-cut" }],
    }).spans,
  }));
  const collisions = spanIdCollisions(unqualified);
  assert.deepEqual(
    collisions.map((c) => c.id),
    ["span-01", "span-02"],
  );
  assert.deepEqual(collisions[0].clips, ["clip-01", "clip-02", "clip-03"]);
  const problems = spanCollisionProblems(unqualified);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /names a different stretch of footage in 3 analyses/);
  assert.match(problems[0], /--clip-id/, "the remedy travels with the refusal");

  const qualified = ["clip-01", "clip-02", "clip-03"].map((clipId) => ({
    clipId,
    spans: candidateSpans({
      durationS: 20,
      boundaries: [{ atS: 8, strength: 0.9, kind: "scene-cut" }],
      clipId,
    }).spans,
  }));
  assert.deepEqual(spanIdCollisions(qualified), []);
  assert.deepEqual(spanCollisionProblems(qualified), []);
});

test("spanIdCollisions falls back to video/path, and never invents a clean sheet", () => {
  const byVideo = [
    { video: "a.mp4", spans: [{ id: "span-01" }] },
    { video: "b.mp4", spans: [{ id: "span-01" }] },
  ];
  assert.deepEqual(spanIdCollisions(byVideo)[0].clips, ["a.mp4", "b.mp4"]);
  assert.deepEqual(spanIdCollisions([]), [], "no analyses is no collision, not a fabricated one");
  assert.deepEqual(spanIdCollisions([{ clipId: "clip-01", spans: [{ id: "span-01" }] }]), []);
});
