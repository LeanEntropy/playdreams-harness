// THE FROZEN BAD CITATIONS for a `/read-video` record. Every case is a citation that READS CORRECT
// — four parts present, an integer inside the extraction's range, a filename of the right shape —
// and names the wrong image, or one nobody can prove is the image the measurement came from. Each
// check is shown FIRING on the bad shape and PASSING on the repaired one.
//
// FIXTURE-ONLY: no ffmpeg, no video, no network, no filesystem. The manifest is a plain object of
// the shape `footage-sweep.mjs` writes and `exists` / `listDir` / `readFile` are injected — which is
// what lets a volatile root, a foreign root and a byte mismatch be asserted on every platform
// without producing 28 GB of frames to assert them against.
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { extractionSlug, frameFileName, framePattern } from "./footage-sweep.mjs";
import { frameDigestSample, SWEEP_STATES } from "./reference-corpus.mjs";
import {
  citationRows,
  citationsVerdict,
  GRADE_BY_DIGEST,
  GRADE_BY_SWEEP,
  resolveCitation,
  underRoot,
  witnessGrade,
} from "./video-read-citation.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIP = "clip-01";
const NAME = "clip-01-native-29p6";
const FPS = 29.629;
const SLUG = extractionSlug({ widthLabel: "native", fps: FPS });
const fileFor = (n) => frameFileName({ clipId: CLIP, slug: SLUG, frame: n });

// Never created on disk. `__fixture-*__` is not a real directory and must not become one.
const READ_ROOT = path.join(HERE, "__fixture-read__", CLIP);
const READ_FRAMES = path.join(READ_ROOT, "frames");
const OTHER_FRAMES = path.join(HERE, "__fixture-other__", CLIP, "frames");
const VOLATILE_FRAMES = path.join(tmpdir(), "playdreams-fixture-sweeps", CLIP);
const SOURCE = path.join(HERE, "__fixture-read__", "source.mp4");

// The recorded frames[]: TEN entries, and index 5 is not among them while 11 is. So frame 5 is
// inside `1..frameCount` and was never written. A sweep driven by footage-sweep.mjs's own cursor
// numbers its frames contiguously, so this shape comes from a truncated or hand-repaired manifest
// rather than from a span sweep — which is the point: membership is decided by the record of what
// was WRITTEN, never inferred from a count.
const INDICES = [1, 2, 3, 4, 6, 7, 8, 9, 10, 11];
const tsOf = (n) => Math.round(((n - 1) / FPS) * 1000) / 1000;

const manifest = (over = {}) => ({
  extraction: NAME,
  clipId: CLIP,
  sourceVideo: SOURCE,
  sourceSha256: "0".repeat(64),
  fpsExtraction: FPS,
  widthLabel: "native",
  width: 720,
  height: 1558,
  frameCount: INDICES.length,
  outDir: READ_FRAMES,
  namingPattern: framePattern({ clipId: CLIP, slug: SLUG }),
  ffmpegArgv: [["-i", SOURCE]],
  frames: INDICES.map((n) => ({ frame: n, file: fileFor(n), tS: tsOf(n) })),
  ...over,
});

/** An injected filesystem: which roots hold which frame files, and which files exist. */
function fsAt(root, { indices = INDICES, sourcePresent = false } = {}) {
  const names = indices.map(fileFor);
  const present = new Set(names.map((n) => path.join(root, n)));
  if (sourcePresent) present.add(SOURCE);
  return {
    listDir: (dir) => (path.resolve(dir) === path.resolve(root) ? names : []),
    exists: (p) => present.has(p) || present.has(path.resolve(p)),
  };
}

const OK_FS = fsAt(READ_FRAMES);
const cite = (over = {}) => ({ clip: CLIP, frame: 7, extraction: NAME, fps: FPS, ...over });
const resolve1 = (c, over = {}) =>
  resolveCitation(c, {
    extractions: { [NAME]: manifest(over.manifest) },
    readRoot: READ_ROOT,
    ...OK_FS,
    ...over.fs,
  });

// ── the repaired shape, so every refusal below is a refusal of ONE thing ──────

test("a complete citation on an extracted frame under the read's own durable root passes", () => {
  const r = resolve1(cite());
  assert.equal(r.ok, true);
  assert.equal(r.grade, "pass");
  assert.equal(r.file, fileFor(7));
  assert.equal(r.sweep, "present");
  assert.equal(r.volatile, false);
  assert.equal(r.tS, tsOf(7));
  assert.equal(path.resolve(r.absPath), path.resolve(path.join(READ_FRAMES, fileFor(7))));
  assert.equal(underRoot(READ_ROOT, r.root), true);
});

test("this extraction's own filename, and a tS inside one frame interval, both pass", () => {
  assert.equal(resolve1(cite({ frame: fileFor(7) })).grade, "pass");
  assert.equal(resolve1(cite({ tS: tsOf(7) + 0.5 / FPS })).grade, "pass");
});

// ── one case per refusal ─────────────────────────────────────────────────────

test("an incomplete citation is refused before anything is looked up", () => {
  for (const k of ["clip", "frame", "extraction", "fps"]) {
    const r = resolve1(cite({ [k]: null }));
    assert.equal(r.grade, "fail");
    assert.equal(r.refusal, "citation-incomplete");
    assert.match(r.reason, new RegExp(`missing "${k}"`));
  }
});

test("a QUOTED fps is refused — a string satisfies presence and switches the arithmetic off", () => {
  const r = resolve1(cite({ fps: "29.629" }));
  assert.equal(r.refusal, "citation-incomplete");
  assert.match(r.reason, /must be a positive finite NUMBER/);
});

test("an unknown extraction is refused — no registry entry, nothing was stamped", () => {
  const r = resolve1(cite({ extraction: "clip-01-native-24" }));
  assert.equal(r.grade, "fail");
  assert.equal(r.refusal, "unknown-extraction");
  assert.match(r.reason, /is not in this read's registry/);
});

test("a citation naming another clip's extraction is refused", () => {
  const r = resolve1(cite({ clip: "clip-02" }));
  assert.equal(r.refusal, "clip-mismatch");
});

test("fps must EQUAL the extraction's fpsExtraction — same clip, different sampling", () => {
  const r = resolve1(cite({ fps: 29.63 }));
  assert.equal(r.grade, "fail");
  assert.equal(r.refusal, "fps-mismatch");
  assert.match(r.reason, /29\.629/);
});

test("a frame INSIDE 1..frameCount but absent from frames[] is refused", () => {
  // 5 is inside 1..10 and was never written; `resolveFrame`'s own bounds check accepts it.
  const r = resolve1(cite({ frame: 5 }));
  assert.equal(r.grade, "fail");
  assert.equal(r.refusal, "frame-not-extracted");
  assert.match(r.reason, /recorded frames\[\]/);
  assert.ok(5 >= 1 && 5 <= manifest().frameCount); // the weaker check would have let it through
});

test("the right index with the WRONG filename is refused", () => {
  const foreign = frameFileName({
    clipId: CLIP,
    slug: extractionSlug({ widthLabel: "720w", fps: 24 }),
    frame: 7,
  });
  const r = resolve1(cite({ frame: foreign }));
  assert.equal(r.grade, "fail");
  assert.equal(r.refusal, "frame-filename-mismatch");
  assert.match(r.reason, new RegExp(fileFor(7).replace(/\./g, "\\.")));
});

test("a declared tS that disagrees with the manifest by more than one frame interval is refused", () => {
  const r = resolve1(cite({ tS: tsOf(7) + 2 / FPS }));
  assert.equal(r.grade, "fail");
  assert.equal(r.refusal, "timestamp-disagreement");
  assert.match(r.reason, /one frame interval/);
});

test("a cited frame that is not on disk anywhere is a FAIL, not a silent pass", () => {
  const r = resolve1(cite(), { fs: fsAt(path.join(HERE, "__fixture-nowhere__")) });
  assert.equal(r.ok, false);
  assert.equal(r.grade, "fail");
  assert.equal(r.refusal, "frame-missing");
  assert.equal(r.sweep, "unresolvable");
});

test("no frames but a present source + recorded argv is UNVERIFIABLE, and says how to restore", () => {
  const r = resolve1(cite(), {
    fs: fsAt(path.join(HERE, "__fixture-nowhere__"), { sourcePresent: true }),
  });
  assert.equal(r.grade, "unverifiable");
  assert.equal(r.sweep, "regenerable");
  assert.match(r.reason, /Restore: node .*reference-corpus\.mjs --regenerate/);
});

test("frames that resolve ONLY from a session scratchpad are UNVERIFIABLE, never a pass", () => {
  const r = resolve1(cite(), {
    manifest: { outDir: VOLATILE_FRAMES },
    fs: fsAt(VOLATILE_FRAMES),
  });
  assert.equal(r.ok, true); // it resolves...
  assert.equal(r.grade, "unverifiable"); // ...and that is not the same as being persisted
  assert.equal(r.volatile, true);
  assert.match(r.reason, /dies with the session/);
});

test("a hit from a root OUTSIDE the read directory is UNVERIFIABLE — the clip-id collision", () => {
  const r = resolve1(cite(), { manifest: { outDir: OTHER_FRAMES }, fs: fsAt(OTHER_FRAMES) });
  assert.equal(r.ok, true);
  assert.equal(r.grade, "unverifiable");
  assert.match(r.reason, /OUTSIDE this read's directory/);
});

test("a PARTIAL sweep is a fail — some citations resolve and the rest silently do not", () => {
  const r = resolve1(cite({ frame: 11 }), { fs: fsAt(READ_FRAMES, { indices: [1, 2, 3] }) });
  assert.equal(r.grade, "fail");
  assert.equal(r.sweep, "partial");
});

// ── the byte witness ─────────────────────────────────────────────────────────

const bytesFor = (salt) => (p) => Buffer.from(`${salt}:${path.basename(p)}`);

test("a byte MISMATCH fails even though every filename is still there", () => {
  const m = manifest();
  const recorded = frameDigestSample(m, READ_FRAMES, { readFile: bytesFor("original") });
  const w = witnessGrade(m, READ_FRAMES, recorded, { readFile: bytesFor("re-encoded") });
  assert.equal(w.state, "mismatch");
  assert.equal(w.grade, "fail");
  assert.ok(w.verdict.mismatches.length > 0);
});

test("a byte match passes, and an UNRECORDED witness is unverifiable rather than a pass", () => {
  const m = manifest();
  const recorded = frameDigestSample(m, READ_FRAMES, { readFile: bytesFor("original") });
  assert.equal(
    witnessGrade(m, READ_FRAMES, recorded, { readFile: bytesFor("original") }).grade,
    "pass",
  );
  assert.equal(
    witnessGrade(m, READ_FRAMES, { frames: [] }, { readFile: bytesFor("x") }).grade,
    "unverifiable",
  );
  assert.equal(GRADE_BY_DIGEST.unrecorded, "unverifiable");
});

// ── the read-level verdict ───────────────────────────────────────────────────

const MEAS = { schemaVersion: 2, measurements: [{ id: "M-001", citation: cite() }] };
const SPANS = {
  schemaVersion: 1,
  spans: [
    {
      id: "level-one-clear",
      clip: CLIP,
      extraction: NAME,
      fps: FPS,
      fromFrame: "f_00002",
      toFrame: "f_00009",
    },
  ],
};
const vOpts = { extractions: { [NAME]: manifest() }, readRoot: READ_ROOT, ...OK_FS };

test("citationRows flattens both ledgers, spans contributing BOTH bounds", () => {
  const rows = citationRows(MEAS, SPANS);
  assert.deepEqual(
    rows.map((r) => r.where),
    ["measurements[M-001]", "spans[level-one-clear].fromFrame", "spans[level-one-clear].toFrame"],
  );
});

test("a read whose citations all resolve durably passes with its census", () => {
  const v = citationsVerdict(MEAS, SPANS, vOpts);
  assert.equal(v.status, "pass");
  assert.equal(v.checked, 3);
  assert.equal(v.of, 3);
});

test("a read that cites NOTHING is unverifiable, not a pass over zero subjects", () => {
  const v = citationsVerdict({ measurements: [] }, { spans: [] }, vOpts);
  assert.equal(v.status, "unverifiable");
  assert.equal(v.of, 0);
});

test("one bad citation fails the read and names where it was", () => {
  const bad = { measurements: [{ id: "M-009", citation: cite({ frame: 5 }) }] };
  const v = citationsVerdict(bad, SPANS, vOpts);
  assert.equal(v.status, "fail");
  assert.equal(v.checked, 2);
  assert.match(v.detail, /measurements\[M-009\]: frame-not-extracted/);
});

test("a span bound that resolves only from a volatile root makes the read unverifiable", () => {
  const v = citationsVerdict(MEAS, SPANS, {
    extractions: { [NAME]: manifest({ outDir: VOLATILE_FRAMES }) },
    readRoot: READ_ROOT,
    ...fsAt(VOLATILE_FRAMES),
  });
  assert.equal(v.status, "unverifiable");
  assert.equal(v.checked, 0);
  assert.match(v.reason, /dies with the session/);
});

test("every sweep state the corpus can report is graded deliberately — none falls through", () => {
  for (const s of SWEEP_STATES) assert.ok(GRADE_BY_SWEEP[s], `sweep state "${s}" is ungraded`);
  assert.equal(GRADE_BY_SWEEP.present, "pass");
});

test("underRoot: a `..name` child is under the root; `..` and a sibling are not", () => {
  const root = path.join(tmpdir(), "vr-root");
  assert.equal(underRoot(root, path.join(root, "..frames", "f.png")), true);
  assert.equal(underRoot(root, root), true);
  assert.equal(underRoot(root, path.join(root, "..", "f.png")), false);
  assert.equal(underRoot(root, path.join(tmpdir(), "vr-root-sibling", "f.png")), false);
});
