// THE FROZEN BAD CORPUS for the reference-intake clip ledger.
//
// Every check here is demonstrated FIRING against real, frozen project data before it is shown
// PASSING. The fixtures are not invented: `__fixtures__/reference-corpus/extractions-bad.json` is
// this project's actual seven-clip extraction registry (minus the per-frame index), and
// `scope-state-bad.json` is its actual `referenceIntake` at the moment the defect was reported (the
// project name, reference title, developer and links renamed to fictional ones) — one
// `video` string and an empty `spans` array describing a seven-clip corpus. A check nobody has seen
// fail is not known to work, and this project has seven documented cases of exactly that.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildMatrix, DIMENSIONS } from "./capability-matrix.mjs";
import { GateError, initState } from "./scope-state.mjs";
import {
  addReferenceClip,
  clipFromExtractionManifest,
  integrityWitness,
  migrateReferenceClips,
  normalizeClip,
  referenceClip,
  referenceClipSpans,
  referenceClips,
  referenceCorpusProblems,
  referenceIntakeLine,
  stampReferenceClipSpans,
  stampReferenceIntake,
} from "./scope-state-reference.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fixture = (n) =>
  JSON.parse(
    readFileSync(path.join(HERE, "__fixtures__", "reference-corpus", `${n}.json`), "utf8"),
  );

const EXTRACTIONS = fixture("extractions-bad");
const BAD_STATE = fixture("scope-state-bad");

const evidenced = () =>
  buildMatrix(
    Object.fromEntries(
      DIMENSIONS.filter((d) => d.loadBearing).map((d) => [
        d.id,
        { state: "observed", evidence: "measured on the validated gameplay span" },
      ]),
    ),
  );

// ── the frozen bad ledger, FIRING ────────────────────────────────────────────

test("CORPUS C1: the frozen ledger cannot say what footage the project is built from", () => {
  const problems = referenceCorpusProblems(BAD_STATE, EXTRACTIONS);
  // Seven stamped extractions; the ledger names none of them.
  for (const clipId of [
    "clip-01",
    "clip-02",
    "clip-03",
    "clip-04",
    "clip-05",
    "clip-06",
    "clip-07",
  ])
    assert.ok(
      problems.some(
        (p) => p.includes(`clip "${clipId}"`) && p.includes("does NOT appear in the gate ledger"),
      ),
      `${clipId} was frozen as absent from the ledger and is no longer reported`,
    );
  assert.ok(problems.some((p) => p.includes("ONE `video` string for a 7-clip corpus")));
});

test("CORPUS C1: the same check PASSES once the extraction registry is folded in", () => {
  const migrated = migrateReferenceClips(BAD_STATE, EXTRACTIONS);
  assert.deepEqual(referenceCorpusProblems(migrated, EXTRACTIONS), []);
  assert.equal(migrated.referenceIntake.clips.length, 7);
  assert.deepEqual(
    migrated.referenceIntake.clips.map((c) => c.id),
    ["clip-01", "clip-02", "clip-03", "clip-04", "clip-05", "clip-06", "clip-07"],
  );
});

test("CORPUS C2: the migration carries the real per-clip identity, not a placeholder", () => {
  const migrated = migrateReferenceClips(BAD_STATE, EXTRACTIONS);
  const c4 = referenceClip(migrated, "clip-04");
  assert.equal(c4.extraction, "clip-04@native/59.846fps/1170x2532");
  assert.equal(c4.fps, 59.846);
  assert.equal(c4.width, 1170);
  assert.equal(c4.height, 2532);
  assert.equal(c4.frameCount, 7067);
  assert.equal(c4.sha256, EXTRACTIONS["clip-04@native/59.846fps/1170x2532"].sourceSha256);
  // A swapped source file is detectable because the witness is content, not a path.
  assert.equal(integrityWitness(c4).kind, "sha256");
});

test("CORPUS C3: the legacy `video` field survives the migration verbatim", () => {
  const migrated = migrateReferenceClips(BAD_STATE, EXTRACTIONS);
  assert.equal(migrated.referenceIntake.video, BAD_STATE.referenceIntake.video);
});

test("CORPUS C4: a clip with no integrity witness is refused, not recorded as a path", () => {
  assert.throws(
    () => normalizeClip({ id: "clip-09", source: "C:/clips/nine.mov" }),
    (e) => e instanceof GateError && /integrity witness/.test(e.message),
  );
  // ...and the weak witness is accepted, because a huge or remote source may not be hashable.
  const weak = normalizeClip({
    id: "clip-09",
    source: "C:/clips/nine.mov",
    bytes: 12,
    mtimeMs: 34,
  });
  assert.equal(integrityWitness(weak).kind, "size+mtime");
});

test("CORPUS C5: a malformed clip id is refused — every citation is qualified by it", () => {
  for (const bad of [undefined, "", "Clip-01", "clip 01", "1-clip"])
    assert.throws(() => normalizeClip({ id: bad, source: "x", sha256: "a" }), GateError);
});

// ── backward compatibility: the single-video project must not move ───────────

test("COMPAT: a pre-clips ledger reads as a ONE-CLIP corpus, never as no corpus", () => {
  const clips = referenceClips(BAD_STATE);
  assert.equal(clips.length, 1);
  assert.equal(clips[0].source, BAD_STATE.referenceIntake.video);
  assert.equal(clips[0].derivedFromLegacyVideo, true);
});

test("COMPAT: a single-video project still validates exactly as before", () => {
  // The 2D mahjong lane's shape: one video, flat --spans, a clean matrix. No clips anywhere.
  let s = initState({ name: "Mahjong Ref", mode: "reference" });
  s = stampReferenceIntake(s, {
    status: "in-progress",
    title: "Mahjong",
    video: "C:/clips/one.mov",
  });
  s = stampReferenceIntake(s, {
    status: "validated",
    title: "Mahjong",
    video: "C:/clips/one.mov",
    spans: ["span-03"],
    matrix: evidenced(),
  });
  assert.equal(s.referenceIntake.status, "validated");
  assert.deepEqual(s.referenceIntake.spans, ["span-03"]);
  assert.equal(s.referenceIntake.video, "C:/clips/one.mov");
  assert.deepEqual(s.referenceIntake.clips, []);
  // And the one-line banner is unchanged for it: a one-clip project says nothing about a corpus.
  assert.ok(!referenceIntakeLine(s).includes("clips="));
});

test("COMPAT: `validated` still refuses an empty span set, with or without clips", () => {
  const s = initState({ name: "Ref", mode: "reference" });
  assert.throws(
    () =>
      stampReferenceIntake(s, { status: "validated", title: "T", spans: [], matrix: evidenced() }),
    (e) => e instanceof GateError && /USER-VALIDATED footage span/.test(e.message),
  );
});

// ── the multi-clip path ──────────────────────────────────────────────────────

test("CLIPS: spans stamped per clip satisfy `validated` without re-passing them flat", () => {
  let s = initState({ name: "sample-game", mode: "reference" });
  s = stampReferenceIntake(s, { status: "in-progress", title: "Bounce Bash" });
  s = migrateReferenceClips(s, EXTRACTIONS);
  s = stampReferenceClipSpans(s, "clip-01", ["level-855-retry-clear"]);
  s = stampReferenceClipSpans(s, "clip-04", ["level-859-clear"]);
  assert.deepEqual(referenceClipSpans(s), ["level-855-retry-clear", "level-859-clear"]);
  s = stampReferenceIntake(s, { status: "validated", title: "Bounce Bash", matrix: evidenced() });
  assert.equal(s.referenceIntake.status, "validated");
  assert.deepEqual(s.referenceIntake.spans, ["level-855-retry-clear", "level-859-clear"]);
  assert.ok(referenceIntakeLine(s).includes("clips=7"));
});

test("CLIPS: an empty per-clip span set is a refusal, not a stamp", () => {
  const s = migrateReferenceClips(initState({ name: "R", mode: "reference" }), EXTRACTIONS);
  assert.throws(() => stampReferenceClipSpans(s, "clip-01", []), GateError);
  assert.throws(() => stampReferenceClipSpans(s, "clip-99", ["a-b"]), GateError);
});

test("CLIPS: re-adding a clip replaces it in place and keeps spans it did not re-supply", () => {
  let s = migrateReferenceClips(initState({ name: "R", mode: "reference" }), EXTRACTIONS);
  s = stampReferenceClipSpans(s, "clip-02", ["level-858-cart-traverse"]);
  const m = EXTRACTIONS["clip-02@native/29.658fps/720x1558"];
  s = addReferenceClip(s, clipFromExtractionManifest(m));
  assert.equal(referenceClips(s).length, 7); // replaced, not appended
  assert.deepEqual(referenceClip(s, "clip-02").spans, ["level-858-cart-traverse"]);
});

test("CLIPS: the migration is idempotent and order-stable", () => {
  const once = migrateReferenceClips(BAD_STATE, EXTRACTIONS, () => "2026-01-01T00:00:00.000Z");
  const twice = migrateReferenceClips(once, EXTRACTIONS, () => "2026-01-01T00:00:00.000Z");
  assert.deepEqual(twice.referenceIntake.clips, once.referenceIntake.clips);
});

test("CLIPS: a ledger clip citing an extraction nothing produced is reported", () => {
  let s = migrateReferenceClips(initState({ name: "R", mode: "reference" }), EXTRACTIONS);
  s = addReferenceClip(s, {
    id: "clip-08",
    source: "C:/clips/eight.mov",
    sha256: "deadbeef",
    extraction: "clip-08@native/30.000fps/720x1558",
  });
  assert.ok(
    referenceCorpusProblems(s, EXTRACTIONS).some((p) =>
      p.includes("points at a frame set nothing produced"),
    ),
  );
});
