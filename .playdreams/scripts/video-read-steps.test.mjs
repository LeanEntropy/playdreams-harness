// THE S3 SUITE: the step wiring, the two caps a probe makes checkable, the span-set refusal, and
// the four verdict parts that only become answerable once a sweep exists.
//
// EVERY CHECK IS SHOWN FIRING ON THE BAD SHAPE AND PASSING ON THE REPAIRED ONE.
//
// NO ffmpeg, NO video, NO network: the child-process runner and the ffprobe result are both
// injected, so what is under test is the composer's own argv, ordering and refusals rather than
// ffmpeg's behaviour.
//
// ONE PROPERTY OF THE FIXTURE IS STATED RATHER THAN WORKED AROUND, exactly as the S2 suite states
// it: `isVolatileRoot` grades ANY path under `os.tmpdir()` volatile, so a citation resolved from a
// temp fixture is `unverifiable` and never a `pass`. The span-resolution part's `pass` branch is
// therefore unreachable here BY DESIGN; the tests below assert the `unverifiable` and `fail`
// branches and say why the third is missing.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { makeTempDir } from "./lib/test-tmp.mjs";
import { absenceVerdict } from "./reference-absence.mjs";
import { basisFor, VideoReadError } from "./video-read-primitives.mjs";
import { newRecord, saveRecord } from "./video-read-record.mjs";
import { enforceCaps, resolveBasis, runSteps } from "./video-read-steps.mjs";
import {
  citedExtractionsPart,
  consultSpanSet,
  SPAN_SET_GAP_ID,
  spanResolutionPart,
  spanSetPart,
  witnessPart,
} from "./video-read-steps-verdict.mjs";
import { validateRead } from "./video-read-validate.mjs";

const CLIP = "gameplay";
const SLUG = "native30";
const EXTRACTION = `${CLIP}@native/30.000fps/720x1558`;
const probeOf = (o = {}) => ({
  rFrameRate: 30,
  avgFrameRate: 29.629,
  width: 720,
  height: 1558,
  nbFrames: 600,
  durationS: 20,
  ...o,
});

const throws = (fn, re) =>
  assert.throws(fn, (e) => {
    assert.ok(
      e instanceof VideoReadError,
      `expected a VideoReadError, got ${e?.name}: ${e?.message}`,
    );
    assert.match(e.message, re);
    return true;
  });

function fixture(tag, basis = {}) {
  const root = makeTempDir(`pd-video-read-steps-${tag}-`);
  const readRoot = path.join(root, "read", CLIP);
  mkdirSync(path.join(readRoot, "frames"), { recursive: true });
  const video = path.join(root, "gameplay.mp4");
  writeFileSync(video, "clip bytes");
  const rec = newRecord({
    clipId: CLIP,
    dir: `read/${CLIP}`,
    source: { path: video, sha256: "deadbeef", bytes: 1024 },
    basis: {
      fps: 30,
      width: "native",
      raw: "0:10",
      whole: false,
      spans: [{ startS: 0, endS: 10 }],
      ...basis,
    },
    caps: { maxDurationS: 1800, maxBytes: 4 * 1024 ** 3, maxFrames: 20000 },
  });
  return { root, readRoot, video, rec };
}

function manifest(outDir, video, frames = 3) {
  return {
    extraction: EXTRACTION,
    clipId: CLIP,
    sourceVideo: video,
    sourceSha256: createHash("sha256").update(readFileSync(video)).digest("hex"),
    fpsNominal: 30,
    fpsAverage: 29.629,
    fpsExtraction: 30,
    widthLabel: "native",
    width: 720,
    height: 1558,
    frameCount: frames,
    outDir,
    namingPattern: `${CLIP}__${SLUG}__f_%05d.png`,
    ffmpegArgv: [["-y"]],
    frames: Array.from({ length: frames }, (_, i) => ({
      frame: i + 1,
      file: `${CLIP}__${SLUG}__f_${String(i + 1).padStart(5, "0")}.png`,
      tS: Number((i / 30).toFixed(3)),
    })),
  };
}

const flagOf = (args, name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

/** The three scripts' writes, at the paths the step layer handed them. `spans` controls how many
 *  candidate spans the analysis emits and `regimes` what the classifier says about each. */
function fakeRunner(video, { frames = 3, regimes = ["static", "affine"], ambiguous = [] } = {}) {
  const calls = [];
  const run = (_bin, argv) => {
    const script = path.basename(argv[0]);
    const args = argv.slice(1);
    calls.push({ script, args });
    if (script === "footage-sweep.mjs") {
      const outDir = flagOf(args, "out-dir");
      mkdirSync(outDir, { recursive: true });
      const m = manifest(outDir, video, frames);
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
          counts: { sceneCuts: regimes.length - 1, motionChanges: 0, spans: regimes.length },
          spans: regimes.map((_, i) => ({
            id: `${CLIP}-span-0${i + 1}`,
            startS: i * 5,
            endS: (i + 1) * 5,
            ambiguous: ambiguous.includes(i),
          })),
        }),
      );
    } else if (script === "footage-camera.mjs") {
      const doc = JSON.parse(readFileSync(flagOf(args, "analysis"), "utf8"));
      const out = {};
      for (const [i, s] of doc.spans.entries())
        out[s.id] = { regime: regimes[i], shakeOnly: false };
      writeFileSync(flagOf(args, "out"), JSON.stringify(out));
    } else if (script === "footage-reference-layout.mjs") {
      // S4's two layout runs. Minimal, because what they measure is the S4 suite's subject; here
      // they only have to exist, so the step ORDER and the resume rule stay assertable.
      const w = Number(flagOf(args, "width"));
      mkdirSync(flagOf(args, "work"), { recursive: true });
      writeFileSync(
        flagOf(args, "out"),
        JSON.stringify({
          ok: true,
          captureSize: { w: 720, h: 1558 },
          analysis: { fps: 5, analysisSize: { w, h: Math.round((w * 1558) / 720) }, crop: null },
          counts: { screens: 1 },
          screens: [{ id: "s1", components: [] }],
        }),
      );
    } else throw new Error(`unexpected script ${script}`);
    return "";
  };
  return { calls, run };
}

// ── the caps a probe makes checkable (D7) ────────────────────────────────────

test("`native` and `whole` are RESOLVED from the probe, never invented", () => {
  const f = fixture("resolve", {
    fps: "native",
    width: "native",
    raw: "whole",
    whole: true,
    spans: null,
  });
  const r = resolveBasis(f.rec.basis, probeOf());
  assert.equal(
    r.fps,
    29.629,
    "native means the MEASURED avg_frame_rate, never the container's nominal",
  );
  assert.deepEqual(r.spans, [{ startS: 0, endS: 20 }], "whole is the clip, as one span");
});

test("the frame cap is refused BEFORE ffmpeg runs, and names narrowing the SPANS — never a lower fps", () => {
  const f = fixture("cap-frames", { fps: "native", raw: "whole", whole: true, spans: null });
  const { calls, run } = fakeRunner(f.video);
  throws(
    () =>
      runSteps(f.readRoot, f.rec, {
        run,
        probe: () => probeOf({ durationS: 1000, avgFrameRate: 60 }),
      }),
    /over --max-frames 20000/,
  );
  throws(
    () =>
      runSteps(f.readRoot, f.rec, {
        run,
        probe: () => probeOf({ durationS: 1000, avgFrameRate: 60 }),
      }),
    /Remedy: narrow --spans\. Do NOT lower --fps/,
  );
  assert.deepEqual(calls, [], "not one child process ran: the refusal lands before the extraction");
});

test("the duration cap is refused on the probe's own number", () => {
  const f = fixture("cap-duration");
  const { calls, run } = fakeRunner(f.video);
  throws(
    () => runSteps(f.readRoot, f.rec, { run, probe: () => probeOf({ durationS: 2000 }) }),
    /over --max-duration 1800s/,
  );
  assert.equal(calls.length, 0);
});

test("a cap the probe could not settle is refused, never passed", () => {
  const f = fixture("cap-unsettled", { fps: "native", raw: "whole", whole: true, spans: null });
  throws(
    () => enforceCaps(f.rec, probeOf({ durationS: null })),
    /reported no duration .* an unmeasured cap is never a pass/,
  );
  // And the residual case: a duration the probe DID give, with a rate it could not measure. That
  // refusal belongs to `resolveFps` and is reused rather than restated — a `native` fps the probe
  // cannot supply must never fall back to the container's nominal rate.
  assert.throws(
    () => enforceCaps(f.rec, probeOf({ avgFrameRate: 0 })),
    /pass --fps explicitly, never assume nominal/,
  );
});

test("a settled run records both caps on the record", () => {
  const f = fixture("cap-record", { fps: "native", raw: "whole", whole: true, spans: null });
  const { run } = fakeRunner(f.video);
  runSteps(f.readRoot, f.rec, { run, probe: () => probeOf() });
  assert.equal(f.rec.caps.durationS, 20);
  assert.equal(f.rec.caps.projectedFrames, Math.ceil(20 * 29.629));
});

// ── the order, and resume by completed step (§6) ─────────────────────────────

test("the five steps run in the ONE order that makes the refusal mean anything", () => {
  const f = fixture("order");
  const { calls, run } = fakeRunner(f.video);
  const { printed } = runSteps(f.readRoot, f.rec, { run, probe: () => probeOf() });
  assert.deepEqual(
    calls.map((c) => c.script),
    [
      "footage-sweep.mjs",
      "footage-spans.mjs",
      "footage-camera.mjs",
      // Native BEFORE default: both --out paths sit in the read root, so both runs share one
      // screens/ directory and the second wipes the first's stills. The surviving ones must be
      // layout.json's, because its own still.path fields point at them.
      "footage-reference-layout.mjs",
      "footage-reference-layout.mjs",
    ],
  );
  assert.ok(
    printed.some((l) => /span set: REFUSED/.test(l)),
    "and the refusal is consulted last",
  );
  assert.equal(f.rec.grids.sweep.extraction, EXTRACTION);
  assert.equal(f.rec.grids.sweep.timebase.includes("presentation timestamps"), true);
});

test("resume is by COMPLETED STEP, not by file existence — and --force re-runs", () => {
  const f = fixture("resume");
  const first = fakeRunner(f.video);
  runSteps(f.readRoot, f.rec, { run: first.run, probe: () => probeOf() });
  assert.equal(first.calls.length, 5);

  const second = fakeRunner(f.video);
  const { printed } = runSteps(f.readRoot, f.rec, { run: second.run, probe: () => probeOf() });
  assert.equal(second.calls.length, 0, "nothing re-ran");
  assert.equal(printed.filter((l) => /already complete/.test(l)).length, 5);
  assert.ok(
    printed.some((l) => /span set:/.test(l)),
    "the consult is pure and always runs",
  );

  const third = fakeRunner(f.video);
  runSteps(f.readRoot, f.rec, { run: third.run, probe: () => probeOf(), force: true });
  assert.equal(third.calls.length, 5);
});

// ── D2c: consult the refusal, record its answer, never authorize ─────────────

test("a mixed-regime clip is REFUSED, and the refusal becomes a coverage GAP rather than a token", () => {
  const f = fixture("refused");
  const { run } = fakeRunner(f.video, { regimes: ["static", "affine"] });
  runSteps(f.readRoot, f.rec, { run, probe: () => probeOf() });
  const s = f.rec.spanSet;
  assert.equal(s.ok, false);
  assert.equal(s.refusal, "mixed-or-ambiguous-footage-requires-user-validated-spans");
  assert.deepEqual(s.regimes, ["static", "affine"]);
  assert.equal(s.gap.id, SPAN_SET_GAP_ID);
  assert.equal(s.gap.limitKind, "coverage", "new footage, or the user naming the spans, closes it");
  assert.equal(s.gap.disposition, "open");
  // No token, no intake state: `footage-intake.mjs` writes REFERENCE_DIR/intake-state.json, which
  // would fold this read into a reference game's stage machine.
  assert.equal("token" in s, false);
});

test("the recorded gap row passes reference-absence.mjs's own validator verbatim", () => {
  const f = fixture("gap-valid");
  const { run } = fakeRunner(f.video);
  runSteps(f.readRoot, f.rec, { run, probe: () => probeOf() });
  const citation = { clip: CLIP, frame: 1, extraction: EXTRACTION, fps: 30 };
  const av = absenceVerdict({
    schemaVersion: 1,
    sweepFps: 30,
    extraction: EXTRACTION,
    screens: [{ id: "gameplay", citation, note: "" }],
    families: [
      {
        id: "tiles",
        coverageArgument: {
          rule: "a tile must be uncovered to be tapped",
          dischargingEvent: "level cleared",
          citation,
        },
      },
    ],
    gaps: [f.rec.spanSet.gap],
  });
  assert.deepEqual(av.problems, [], "S5 must be able to land the row as-is");
  assert.equal(av.productionMayStart, false, "an open load-bearing coverage gap blocks production");
});

test("a single static span needs no selection; an ambiguous one does", () => {
  const one = fixture("single");
  runSteps(one.readRoot, one.rec, {
    run: fakeRunner(one.video, { regimes: ["static"] }).run,
    probe: () => probeOf(),
  });
  assert.equal(one.rec.spanSet.ok, true);
  assert.equal(one.rec.spanSet.selectionRequired, false);

  const amb = fixture("ambiguous");
  runSteps(amb.readRoot, amb.rec, {
    run: fakeRunner(amb.video, { regimes: ["static"], ambiguous: [0] }).run,
    probe: () => probeOf(),
  });
  assert.equal(amb.rec.spanSet.ok, false, "an ambiguous boundary is not a soft warning");
});

test("a user-validated span set is accepted; an unknown id is refused rather than narrowed to nothing", () => {
  const f = fixture("select");
  const { run } = fakeRunner(f.video);
  runSteps(f.readRoot, f.rec, { run, probe: () => probeOf() });
  assert.equal(f.rec.spanSet.ok, false);

  throws(
    () => consultSpanSet(f.readRoot, f.rec, { selectedIds: ["not-a-span"] }),
    /unknown span id/,
  );

  consultSpanSet(f.readRoot, f.rec, { selectedIds: [`${CLIP}-span-01`] });
  assert.equal(f.rec.spanSet.ok, true);
  assert.deepEqual(f.rec.spanSet.selectedIds, [`${CLIP}-span-01`]);
  assert.equal(f.rec.spanSet.gap, null);
});

test("with no camera classification the decision FAILS CLOSED and grades unverifiable, never pass", () => {
  const f = fixture("closed");
  writeFileSync(
    path.join(f.readRoot, "analysis.json"),
    JSON.stringify({ spans: [{ id: `${CLIP}-span-01`, ambiguous: false }] }),
  );
  consultSpanSet(f.readRoot, f.rec, {});
  assert.equal(f.rec.spanSet.ok, false);
  assert.deepEqual(f.rec.spanSet.regimes, ["unknown"]);
  assert.equal(spanSetPart(f.rec, { measurements: [] }).status, "unverifiable");
});

// ── the D4 parts ─────────────────────────────────────────────────────────────

test("spanSetPart: unconsulted, refused, refused-with-a-record-standing-on-it, accepted", () => {
  const f = fixture("part");
  const empty = { measurements: [] };
  assert.match(spanSetPart(f.rec, empty).reason, /has never been consulted/);

  const { run } = fakeRunner(f.video);
  runSteps(f.readRoot, f.rec, { run, probe: () => probeOf() });
  assert.equal(
    spanSetPart(f.rec, empty).status,
    "unverifiable",
    "refused, but nothing stands on it",
  );

  const standing = {
    measurements: [{ id: "M-001", enumeration: { spanRef: "level-860-clear" } }],
  };
  const bad = spanSetPart(f.rec, standing);
  assert.equal(bad.status, "fail");
  assert.match(bad.detail, /stand on a span .* while the span set is REFUSED/);

  consultSpanSet(f.readRoot, f.rec, { selectedIds: [`${CLIP}-span-01`] });
  assert.equal(spanSetPart(f.rec, standing).status, "pass");
});

test("spanResolutionPart: an unregistered extraction FAILS; a resolvable bound in a temp tree is unverifiable", () => {
  const f = fixture("span-resolution");
  const { run } = fakeRunner(f.video);
  runSteps(f.readRoot, f.rec, { run, probe: () => probeOf() });
  const registryPath = path.join(f.readRoot, "extractions.json");

  const none = spanResolutionPart({ spans: [] }, { registryPath, readRoot: f.readRoot });
  assert.equal(none.status, "unverifiable");

  const span = (over) => ({
    spans: [
      {
        id: "level-860-clear",
        clip: CLIP,
        extraction: EXTRACTION,
        fps: 30,
        fromFrame: 1,
        toFrame: 3,
        ...over,
      },
    ],
  });
  const ghost = spanResolutionPart(span({ extraction: "nobody-stamped-this" }), {
    registryPath,
    readRoot: f.readRoot,
  });
  assert.equal(ghost.status, "fail");
  assert.match(ghost.detail, /is not a key of this read's registry/);

  // The bounds DO resolve — and the fixture lives under os.tmpdir(), which `isVolatileRoot` grades
  // volatile, so the honest grade is `unverifiable`. That is the tool being right, not the test
  // being weak: a read whose frames live in a temp tree is gone the day the citation is used.
  const ok = spanResolutionPart(span({}), { registryPath, readRoot: f.readRoot });
  assert.equal(ok.status, "unverifiable");
  assert.equal(ok.of, 2, "both bounds of one span are two subjects, not one");
  assert.match(ok.reason, /dies with the session|volatile/i);
});

test("citedExtractionsPart: a ledger citing NOTHING is unverifiable — an unasked question", () => {
  const f = fixture("cited");
  const { run } = fakeRunner(f.video);
  runSteps(f.readRoot, f.rec, { run, probe: () => probeOf() });
  const measPath = path.join(f.readRoot, "measurements.json");
  writeFileSync(measPath, JSON.stringify({ schemaVersion: 2, measurements: [] }));
  const registryPath = path.join(f.readRoot, "extractions.json");
  assert.equal(citedExtractionsPart(measPath, registryPath).status, "unverifiable");

  writeFileSync(
    measPath,
    JSON.stringify({
      schemaVersion: 2,
      measurements: [
        { id: "M-001", citation: { clip: CLIP, frame: 1, extraction: EXTRACTION, fps: 30 } },
      ],
    }),
  );
  assert.equal(
    citedExtractionsPart(measPath, registryPath).status,
    "pass",
    "the cited extraction's source sha256 and frame count both still match",
  );
});

test("the byte witness records on first sight, matches on the second, and FAILS on a swapped frame", () => {
  const f = fixture("witness");
  const { run } = fakeRunner(f.video);
  runSteps(f.readRoot, f.rec, { run, probe: () => probeOf() });
  const registryPath = path.join(f.readRoot, "extractions.json");

  const first = witnessPart(f.rec, registryPath);
  assert.equal(first.status, "unverifiable", "a witness has one reading until it has two");
  assert.match(first.reason, /FIRST time/);
  assert.equal(f.rec.frameDigests.frames.length, 3);

  assert.equal(witnessPart(f.rec, registryPath).status, "pass");

  // The file COUNT stays perfect through a re-encode, a truncated copy and a swapped sweep. Only
  // the bytes tell them apart, which is the whole reason this second channel exists.
  writeFileSync(path.join(f.readRoot, "frames", `${CLIP}__${SLUG}__f_00002.png`), "SWAPPED");
  const bad = witnessPart(f.rec, registryPath);
  assert.equal(bad.status, "fail");
  assert.match(bad.detail, /f_00002/);
});

test("the byte witness is unverifiable — never a pass — when no sweep has run", () => {
  const f = fixture("witness-none");
  const v = witnessPart(f.rec, path.join(f.readRoot, "extractions.json"));
  assert.equal(v.status, "unverifiable");
  assert.match(v.reason, /no sweep has run/);
});

test("a sweep grid naming an extraction the registry does not hold is a FAIL, not a shrug", () => {
  const f = fixture("witness-ghost");
  f.rec.grids.sweep = { extraction: "ghost@native/30.000fps/720x1558" };
  writeFileSync(path.join(f.readRoot, "extractions.json"), "{}");
  const v = witnessPart(f.rec, path.join(f.readRoot, "extractions.json"));
  assert.equal(v.status, "fail");
  assert.match(v.detail, /the record and the registry disagree/);
});

// ── the whole-read verdict, through the CLI's own assembly ───────────────────

test("a corrupt spans.json now FAILS the read — `loadSpans` returns null for missing AND malformed", () => {
  const f = fixture("corrupt");
  saveRecord(f.readRoot, f.rec);
  writeFileSync(path.join(f.readRoot, "spans.json"), "{ not json");
  writeFileSync(
    path.join(f.readRoot, "measurements.json"),
    JSON.stringify({ schemaVersion: 2, measurements: [] }),
  );
  const { v } = validateRead(f.readRoot);
  assert.equal(v.status, "fail");
  assert.match(v.detail, /present and did not parse/);

  writeFileSync(
    path.join(f.readRoot, "spans.json"),
    JSON.stringify({ schemaVersion: 1, spans: [] }),
  );
  assert.equal(
    validateRead(f.readRoot).v.status,
    "unverifiable",
    "an EMPTY registry is not a broken one",
  );
});

test("validate persists a first byte witness BEFORE it stamps the basis hash", () => {
  // `frameDigests` is inside the basis (D8 step 1), so a validation stamped with a hash the save
  // then changes is stale the instant it is written — and D8 step 2 would refuse the hand-off
  // forever. The record is published first, then hashed.
  const f = fixture("witness-basis");
  const { run } = fakeRunner(f.video);
  runSteps(f.readRoot, f.rec, { run, probe: () => probeOf() });
  saveRecord(f.readRoot, f.rec);
  writeFileSync(
    path.join(f.readRoot, "spans.json"),
    JSON.stringify({ schemaVersion: 1, spans: [] }),
  );
  writeFileSync(
    path.join(f.readRoot, "measurements.json"),
    JSON.stringify({ schemaVersion: 2, measurements: [] }),
  );

  validateRead(f.readRoot);
  const stamped = JSON.parse(readFileSync(path.join(f.readRoot, "read.json"), "utf8"));
  assert.equal(stamped.frameDigests.frames.length, 3);
  assert.equal(
    stamped.validations.at(-1).basisHash,
    basisFor(f.readRoot).hash,
    "the recorded validation is bound to the basis that is actually on disk",
  );
});
