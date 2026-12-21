// THE FROZEN BAD CORPUS for frame resolution.
//
// The fixture is this project's real seven-clip extraction registry, and the injected filesystem
// below is the MEASURED state of the project at the moment the defect was reported: every recorded
// `outDir` points into a session scratchpad that no longer exists, `frames/sweeps/` holds exactly
// one directory (clip-02) containing a manifest and zero PNGs, and the seven source videos are all
// still on disk. So 0 of 7 clips resolve, and every one of them is restorable. Each check is shown
// FIRING on that state and PASSING on the repaired one.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { referenceAnalysisPath } from "./paths.mjs";
import {
  analysisSidecarPlan,
  corpusDigestReport,
  corpusReport,
  defaultSweepRoot,
  digestVerdict,
  EXIT,
  frameDigestSample,
  frameFileFor,
  framePrefixOf,
  isVolatileRoot,
  migrateAnalysisDoc,
  regenerateArgv,
  resolveFrame,
  sameVideo,
  sampleFrameIndices,
  sweepStatus,
} from "./reference-corpus.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORPUS_CLI = path.join(HERE, "reference-corpus.mjs");
const fixture = (n) =>
  JSON.parse(
    readFileSync(path.join(HERE, "__fixtures__", "reference-corpus", `${n}.json`), "utf8"),
  );

const EXTRACTIONS = fixture("extractions-bad");
const ANALYSES = fixture("analyses-bad");
const clip = (id) => Object.values(EXTRACTIONS).find((m) => m.clipId === id);

// The measured filesystem, as an injectable pair. `dirs` maps a directory to its entries; anything
// not listed does not exist. `files` is the set of paths that exist.
function fsOf({ dirs = {}, files = [] } = {}) {
  const norm = (p) => path.normalize(p);
  const D = new Map(Object.entries(dirs).map(([k, v]) => [norm(k), v]));
  const F = new Set(files.map(norm));
  return {
    listDir: (d) => {
      const e = D.get(norm(d));
      if (!e) throw new Error("ENOENT");
      return e;
    },
    exists: (p) => F.has(norm(p)) || D.has(norm(p)),
  };
}

// Sources present, sweeps gone, `frames/sweeps/clip-02/` holding only its manifest.
const MEASURED = fsOf({
  dirs: { ".playdreams/var/reference/frames/sweeps/clip-02": ["extraction-manifest.json"] },
  files: Object.values(EXTRACTIONS).map((m) => m.sourceVideo),
});

// ── the frozen bad state, FIRING ─────────────────────────────────────────────

test("SWEEP W1: 0 of 7 clips have a persisted canonical sweep", () => {
  const r = corpusReport(EXTRACTIONS, MEASURED);
  assert.equal(r.counts.total, 7);
  assert.equal(r.counts.present, 0);
  assert.equal(r.ok, false);
  assert.equal(r.problems.length, 7);
});

test("SWEEP W2: every one of them is REGENERABLE, and says so with the command", () => {
  const r = corpusReport(EXTRACTIONS, MEASURED);
  assert.equal(r.counts.regenerable, 7);
  assert.equal(r.counts.unresolvable, 0);
  for (const p of r.problems)
    assert.match(p, /--regenerate --clip clip-\d+ --dir <durable> --apply/);
});

test("SWEEP W2b: clip-05's restore path is flagged at risk — its SOURCE is session-scoped too", () => {
  // Measured: six sources sit in Downloads; clip-05's sits in `.claude/uploads/<session-id>/`. A
  // regenerable verdict that does not say this is a promise the harness cannot keep.
  const s = sweepStatus(clip("clip-05"), MEASURED);
  assert.equal(s.state, "regenerable");
  assert.equal(s.sourceVolatile, true);
  assert.match(s.reason, /this restore path is at risk too/);
  assert.equal(sweepStatus(clip("clip-01"), MEASURED).sourceVolatile, false);
});

test("SWEEP W6: FIRING on the live corpus — frames that exist ONLY in a scratchpad are VOLATILE", () => {
  // This is the state of this project on 2026-08-17: all seven sweeps resolve, all seven from a
  // session scratchpad. "Resolves right now" is not "is persisted", and the check refuses to
  // collapse them — `present` is 0 of 7 while every frame is on disk.
  const m = clip("clip-03");
  const scratch = "C:/Users/alice/AppData/Local/Temp/claude/proj/session/scratchpad/sweeps/clip-03";
  const live = fsOf({
    dirs: { [scratch]: Array.from({ length: m.frameCount }, (_, i) => frameFileFor(m, i + 1)) },
    files: Object.values(EXTRACTIONS).map((x) => x.sourceVideo),
  });
  const s = sweepStatus(m, { ...live, extraRoots: [path.dirname(scratch)] });
  assert.equal(s.state, "volatile");
  assert.equal(s.found, 3536);
  assert.deepEqual(s.durableRoots, []);
  assert.match(s.reason, /dies with the session/);
  assert.equal(
    corpusReport(EXTRACTIONS, { ...live, extraRoots: [path.dirname(scratch)] }).counts.present,
    0,
  );
});

test("SWEEP W6 PASS: a durable copy wins over the scratchpad, even though the scratchpad is listed first", () => {
  const m = clip("clip-03");
  const scratch = "C:/Users/alice/AppData/Local/Temp/claude/proj/session/scratchpad/sweeps/clip-03";
  const frames = Array.from({ length: m.frameCount }, (_, i) => frameFileFor(m, i + 1));
  const both = fsOf({
    dirs: { [scratch]: frames, "D:/footage/clip-03": frames },
    files: [
      ...Object.values(EXTRACTIONS).map((x) => x.sourceVideo),
      `D:/footage/clip-03/${frameFileFor(m, 7)}`,
    ],
  });
  const s = sweepStatus(m, { ...both, extraRoots: [path.dirname(scratch), "D:/footage"] });
  assert.equal(s.state, "present");
  assert.equal(path.normalize(s.root), path.normalize("D:/footage/clip-03"));
  const r = resolveFrame("clip-03:7", EXTRACTIONS, {
    ...both,
    extraRoots: [path.dirname(scratch), "D:/footage"],
  });
  assert.equal(r.ok, true);
  assert.equal(r.volatile, false);
});

test("VOLATILE: the root classifier names the three shapes this project actually produced", () => {
  assert.ok(isVolatileRoot("C:/Users/U/AppData/Local/Temp/claude/x/y/scratchpad/sweeps/clip-01"));
  assert.ok(isVolatileRoot("C:\\Users\\alice\\.claude\\uploads\\641d96e5\\a.mov"));
  assert.ok(isVolatileRoot(path.join(tmpdir(), "playdreams-sweeps", "clip-01")));
  assert.ok(!isVolatileRoot("C:/Users/alice/Downloads/capture.mov"));
  assert.ok(!isVolatileRoot(".playdreams/var/reference/frames/sweeps/clip-02"));
  assert.ok(!isVolatileRoot(""));
});

test("SWEEP W3: the clip-02 sweep directory that holds a manifest and no PNGs is not 'present'", () => {
  // The single existing sweeps/ directory is exactly the trap: it looks like a persisted sweep and
  // resolves nothing, because a manifest is not a frame.
  const s = sweepStatus(clip("clip-02"), MEASURED);
  assert.equal(s.state, "regenerable");
  assert.equal(s.found, 0);
  assert.equal(s.expected, 607);
});

test("SWEEP W4: a source that is GONE is unresolvable, and is never called regenerable", () => {
  const noSources = fsOf({ dirs: {}, files: [] });
  const s = sweepStatus(clip("clip-05"), noSources);
  assert.equal(s.state, "unresolvable");
  assert.match(s.reason, /the source video is gone/);
});

test("SWEEP W5: a PARTIAL sweep is reported as partial, never rounded up to present", () => {
  const half = fsOf({
    dirs: {
      "C:/restored/clip-02": Array.from({ length: 300 }, (_, i) =>
        frameFileFor(clip("clip-02"), i + 1),
      ),
    },
    files: Object.values(EXTRACTIONS).map((m) => m.sourceVideo),
  });
  const s = sweepStatus(clip("clip-02"), { ...half, extraRoots: ["C:/restored"] });
  assert.equal(s.state, "partial");
  assert.equal(s.found, 300);
  assert.match(s.reason, /silently fails the rest/);
});

// ── ...and PASSING once the sweep is restored ────────────────────────────────

test("SWEEP W1/W2 PASS: a restored root makes the clip resolve", () => {
  const m = clip("clip-01");
  const restored = fsOf({
    dirs: {
      "C:/restored/clip-01": Array.from({ length: m.frameCount }, (_, i) => frameFileFor(m, i + 1)),
    },
    files: Object.values(EXTRACTIONS).map((x) => x.sourceVideo),
  });
  const s = sweepStatus(m, { ...restored, extraRoots: ["C:/restored"] });
  assert.equal(s.state, "present");
  assert.equal(s.found, 1675);
  assert.equal(path.normalize(s.root), path.normalize("C:/restored/clip-01"));
});

// ── the resolver ─────────────────────────────────────────────────────────────

test("RESOLVE R1: a citation into a missing sweep answers WHY and how to restore it", () => {
  const r = resolveFrame("clip-01:870", EXTRACTIONS, MEASURED);
  assert.equal(r.ok, false);
  assert.equal(r.file, "clip-01__native29p6__f_00870.png");
  assert.equal(r.sweep, "regenerable");
  assert.match(r.restore, /--regenerate --clip clip-01 --apply/);
});

test("RESOLVE R2: the same citation resolves to an absolute path once the frames exist", () => {
  const m = clip("clip-01");
  const restored = fsOf({
    dirs: { "C:/restored/clip-01": [frameFileFor(m, 870)] },
    files: ["C:/restored/clip-01/clip-01__native29p6__f_00870.png"],
  });
  const r = resolveFrame("clip-01:870", EXTRACTIONS, { ...restored, extraRoots: ["C:/restored"] });
  assert.equal(r.ok, true);
  assert.equal(
    path.normalize(r.path),
    path.normalize(path.resolve("C:/restored/clip-01/clip-01__native29p6__f_00870.png")),
  );
  assert.equal(r.extraction, "clip-01@native/29.629fps/720x1558");
});

test("RESOLVE R3: a full frame filename is accepted as the citation", () => {
  const r = resolveFrame("clip-04__native59p8__f_03176.png", EXTRACTIONS, MEASURED);
  assert.equal(r.clipId, "clip-04");
  assert.equal(r.frame, 3176);
});

test("RESOLVE R4: a frame past the end of the extraction is refused, not searched for", () => {
  const r = resolveFrame("clip-02:9999", EXTRACTIONS, MEASURED);
  assert.equal(r.ok, false);
  assert.match(r.reason, /outside clip-02's extraction \(1\.\.607\)/);
});

test("RESOLVE R5: an unknown clip and an unparseable citation are distinguished", () => {
  assert.match(resolveFrame("clip-42:1", EXTRACTIONS, MEASURED).reason, /no stamped extraction/);
  assert.match(resolveFrame("frame 12", EXTRACTIONS, MEASURED).reason, /not a resolvable citation/);
});

// ── regeneration is deterministic, and never guesses ─────────────────────────

test("REGEN G1: the recorded argv is replayed verbatim, retargeted only at the output", () => {
  const m = clip("clip-01");
  const [argv] = regenerateArgv(m, "C:/restored/clip-01");
  const original = m.ffmpegArgv[0];
  assert.deepEqual(argv.slice(0, -1), original.slice(0, -1)); // -ss / -t / -vf fps= / -start_number unchanged
  assert.ok(argv.includes("fps=29.629"));
  assert.equal(
    path.normalize(argv[argv.length - 1]),
    path.normalize("C:/restored/clip-01/clip-01__native29p6__f_%05d.png"),
  );
});

test("REGEN G2: an argv that does not end with its own output pattern is refused", () => {
  const m = { ...clip("clip-01"), ffmpegArgv: [["-i", "in.mov", "-f", "null", "-"]] };
  assert.throws(() => regenerateArgv(m, "C:/x"), /refusing to guess which argument is the output/);
});

test("REGEN G3: the default sweep root is the project's own durable, gitignored sweeps dir", () => {
  const root = makeTempDir("corpus-root-");
  const target = defaultSweepRoot({}, root);
  assert.equal(path.resolve(target), path.resolve(root, ".playdreams/var/reference/frames/sweeps"));
});

// ── the analysis-sidecar convention ──────────────────────────────────────────

const sidecarsFrom = (list) =>
  list.map((a) => ({
    path: path.join(".playdreams/var/reference", a.file),
    doc: { video: a.video, spans: a.spans },
  }));

test("SIDECAR S1: the four ad-hoc names are all off-convention, and are FILED BY VIDEO not by name", () => {
  const plan = analysisSidecarPlan(sidecarsFrom(ANALYSES.analyses), EXTRACTIONS);
  assert.equal(plan.migrations.length, 4);
  const byFile = Object.fromEntries(plan.migrations.map((m) => [path.basename(m.from), m.clipId]));
  // `clip2` vs `clip03` is the naming defect; the video path is what actually identifies the clip.
  assert.deepEqual(byFile, {
    "footage-analysis.json": "clip-01",
    "footage-analysis-clip2.json": "clip-02",
    "footage-analysis-clip03.json": "clip-03",
    "footage-analysis-clip04.json": "clip-04",
  });
  assert.equal(
    path.normalize(plan.migrations[0].to),
    path.normalize(referenceAnalysisPath("clip-01")),
  );
});

test("SIDECAR S2: the three clips with no analysis are a REPORTED GAP, not a naming violation", () => {
  const plan = analysisSidecarPlan(sidecarsFrom(ANALYSES.analyses), EXTRACTIONS);
  assert.deepEqual(plan.missing.sort(), ["clip-05", "clip-06", "clip-07"]);
  assert.deepEqual(plan.problems, []);
});

test("SIDECAR S3: PASSES once the files are at the canonical per-clip path", () => {
  const migrated = ANALYSES.analyses.map((a, i) => ({
    path: referenceAnalysisPath(`clip-0${i + 1}`),
    doc: { video: a.video, spans: a.spans },
  }));
  const plan = analysisSidecarPlan(migrated, EXTRACTIONS);
  assert.deepEqual(plan.migrations, []);
  assert.deepEqual(plan.problems, []);
});

test("SIDECAR S3b: once migrated, the legacy names are SUPERSEDED, not violations and not deleted", () => {
  // `intake-state.json`'s tamper token attests `footage-analysis.json`'s exact bytes. Deleting it to
  // tidy a filename would invalidate a real earned permission, so the migration copies forward and
  // the check stops complaining about a name that now has a canonical counterpart.
  const legacy = sidecarsFrom(ANALYSES.analyses);
  const canonical = ANALYSES.analyses.map((a, i) => ({
    path: referenceAnalysisPath(`clip-0${i + 1}`),
    doc: { video: a.video, spans: a.spans },
  }));
  const plan = analysisSidecarPlan([...legacy, ...canonical], EXTRACTIONS);
  assert.deepEqual(plan.migrations, []);
  assert.equal(plan.superseded.length, 4);
  assert.deepEqual(plan.problems, []);
});

test("SIDECAR S4: an analysis whose video matches no extraction is refused, never filed by guess", () => {
  const plan = analysisSidecarPlan(
    [
      {
        path: ".playdreams/var/reference/footage-analysis-clip9.json",
        doc: { video: "C:/nope.mov", spans: [] },
      },
    ],
    EXTRACTIONS,
  );
  assert.equal(plan.migrations.length, 0);
  assert.match(plan.problems[0], /matches no stamped extraction/);
});

test("SIDECAR S5: migration clip-qualifies the span ids and keeps the legacy map", () => {
  const src = ANALYSES.analyses.find((a) => a.file === "footage-analysis.json");
  const doc = migrateAnalysisDoc({ video: src.video, spans: src.spans }, "clip-01");
  assert.equal(doc.clipId, "clip-01");
  assert.equal(doc.spanIdsQualified, true);
  assert.equal(doc.spans[6].id, "clip-01-span-07");
  assert.equal(doc.legacySpanIds["span-07"], "clip-01-span-07");
  // Idempotent: re-running does not double-prefix.
  assert.equal(migrateAnalysisDoc(doc, "clip-01").spans[6].id, "clip-01-span-07");
});

test("SIDECAR: path comparison is separator- and case-insensitive (Windows sources, POSIX ledger)", () => {
  assert.ok(sameVideo("C:\\Users\\U\\a.MOV", "c:/users/u/a.mov"));
  assert.ok(!sameVideo("", ""));
});

test("PREFIX: the frame prefix and file name come from the manifest's own naming pattern", () => {
  assert.equal(framePrefixOf(clip("clip-06")), "clip-06__native30__f_");
  assert.equal(frameFileFor(clip("clip-06"), 41), "clip-06__native30__f_00041.png");
});

// ── the byte witness: the only check here that reads the frames, not their names ──
//
// EVERY test above this line is satisfied by an empty file with the right name. These are the ones
// that are not, and they exist because the previous version of this module claimed pixel evidence
// while counting `readdirSync` entries. A sweep with a perfect file COUNT and wrong BYTES is the
// case a filename check cannot see, and it is the realistic one: a re-encode, a truncated copy, an
// interrupted ffmpeg run, a swapped source.

// A byte-level filesystem: `bytes` maps an absolute-ish path to its content. Injected as `readFile`
// so a frozen corpus needs no disk and a tamper can be demonstrated exactly.
function bytesOf(map) {
  const norm = (p) => path.normalize(p);
  const B = new Map(Object.entries(map).map(([k, v]) => [norm(k), Buffer.from(v)]));
  return (p) => {
    const b = B.get(norm(p));
    if (!b) throw new Error("ENOENT");
    return b;
  };
}

const sweepBytes = (m, root, mutate = () => null) =>
  Object.fromEntries(
    sampleFrameIndices(m.frameCount).map((i) => [
      path.join(root, frameFileFor(m, i)),
      mutate(i) ?? `PNG-bytes-${m.clipId}-${i}`,
    ]),
  );

test("DIGEST D1: the sample is deterministic, spans first to last, and never exceeds the sweep", () => {
  assert.deepEqual(sampleFrameIndices(423), [1, 61, 122, 182, 242, 302, 363, 423]);
  assert.deepEqual(sampleFrameIndices(423), sampleFrameIndices(423)); // same answer next year
  assert.deepEqual(sampleFrameIndices(3), [1, 2, 3]); // a short sweep is witnessed whole
  assert.deepEqual(sampleFrameIndices(1), [1]);
  assert.deepEqual(sampleFrameIndices(0), []);
  const s = sampleFrameIndices(7067);
  assert.equal(s[0], 1);
  assert.equal(s[s.length - 1], 7067); // the two frames an interrupted ffmpeg run differs on
});

test("DIGEST D2: FIRING — one tampered frame is caught although the file COUNT is perfect", () => {
  // clip-05 is the 423-frame clip whose regeneration was checked by hand. This is that check as a
  // property of the tool: same names, same count, one different byte.
  const m = clip("clip-05");
  const root = "D:/footage/clip-05";
  const recorded = frameDigestSample(m, root, { readFile: bytesOf(sweepBytes(m, root)) });
  const tampered = frameDigestSample(m, root, {
    readFile: bytesOf(
      sweepBytes(m, root, (i) => (i === 242 ? "PNG-bytes-clip-05-242-REENCODED" : null)),
    ),
  });
  assert.equal(recorded.frames.length, 8);
  assert.equal(tampered.frames.length, 8); // nothing is missing; only the bytes moved
  const v = digestVerdict(recorded, tampered);
  assert.equal(v.state, "mismatch");
  assert.equal(v.mismatches.length, 1);
  assert.equal(v.mismatches[0].frame, 242);
  assert.match(v.reason, /right names and NOT the bytes/);
});

test("DIGEST D3: PASSING — an identical sweep at a different root hashes byte-identical", () => {
  // The 423-of-423 regeneration claim, in the form the artifact can actually assert.
  const m = clip("clip-05");
  const recorded = frameDigestSample(m, "C:/scratch/clip-05", {
    readFile: bytesOf(sweepBytes(m, "C:/scratch/clip-05")),
  });
  const restored = frameDigestSample(m, "D:/restored/clip-05", {
    readFile: bytesOf(sweepBytes(m, "D:/restored/clip-05")),
  });
  const v = digestVerdict(recorded, restored);
  assert.equal(v.state, "match");
  assert.equal(v.checked, 8);
  assert.equal(v.unreadable.length, 0);
});

test("DIGEST D4: a clip nobody has witnessed reads UNRECORDED — never as a pass", () => {
  const v = digestVerdict(
    undefined,
    frameDigestSample(clip("clip-01"), "D:/x", { readFile: bytesOf({}) }),
  );
  assert.equal(v.state, "unrecorded");
  assert.equal(v.checked, 0);
  assert.match(v.reason, /right NUMBER of files is not thereby the sweep/);
  // ...and an empty recorded set is the same state, not a vacuous match.
  assert.equal(digestVerdict({ frames: [] }, { frames: [] }).state, "unrecorded");
});

test("DIGEST D5: a witnessed frame that has GONE is a mismatch, never silently dropped", () => {
  const m = clip("clip-05");
  const root = "D:/footage/clip-05";
  const full = sweepBytes(m, root);
  const recorded = frameDigestSample(m, root, { readFile: bytesOf(full) });
  const holed = { ...full };
  delete holed[path.normalize(path.join(root, frameFileFor(m, 1)))];
  const observed = frameDigestSample(m, root, { readFile: bytesOf(holed) });
  assert.equal(observed.missing.length, 1);
  const v = digestVerdict(recorded, observed);
  assert.equal(v.state, "mismatch");
  assert.equal(v.unreadable[0].frame, 1);
  assert.equal(v.checked, 7); // seven were checkable; the eighth is reported, not assumed fine
});

test("DIGEST D6: the corpus report only samples clips that resolve, and a mismatch is a problem", () => {
  const m = clip("clip-03");
  const scratch = "C:/Users/alice/AppData/Local/Temp/claude/proj/session/scratchpad/sweeps/clip-03";
  const live = fsOf({
    dirs: { [scratch]: Array.from({ length: m.frameCount }, (_, i) => frameFileFor(m, i + 1)) },
    files: Object.values(EXTRACTIONS).map((x) => x.sourceVideo),
  });
  const report = corpusReport(EXTRACTIONS, { ...live, extraRoots: [path.dirname(scratch)] });
  const good = sweepBytes(m, scratch);
  const recorded = frameDigestSample(m, scratch, { readFile: bytesOf(good) });

  // Six of the seven clips do not resolve at all, so there is nothing to hash for them.
  const clean = corpusDigestReport(report, EXTRACTIONS, {
    previous: { "clip-03": recorded },
    readFile: bytesOf(good),
  });
  assert.equal(clean.clips.length, 1);
  assert.equal(clean.clips[0].sweepState, "volatile"); // a VOLATILE sweep is still witnessable
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.unrecorded, []);

  const bad = corpusDigestReport(report, EXTRACTIONS, {
    previous: { "clip-03": recorded },
    readFile: bytesOf(sweepBytes(m, scratch, (i) => (i === 1 ? "swapped" : null))),
  });
  assert.equal(bad.ok, false);
  assert.match(bad.problems[0], /clip clip-03 BYTE MISMATCH/);

  // And with no prior witness the same corpus is UNRECORDED — reported, not counted as verified.
  const none = corpusDigestReport(report, EXTRACTIONS, { previous: {}, readFile: bytesOf(good) });
  assert.deepEqual(none.unrecorded, ["clip-03"]);
  assert.equal(none.ok, true); // "never hashed" is not a byte failure; it is a gap, and it is named
});

// ── THE THREE EXIT STATES OF `--verify` ─────────────────────────────────────────────────────────
// `0 of 0` CANNOT FAIL. `corpusReport` builds `problems` by filtering clips whose state is not
// "present"; with nothing registered that filter runs over an empty array and comes back empty, so
// every failure clause was falsy and the CLI printed "[V] every clip's canonical sweep resolves,
// and 0 of 0 match their recorded byte witness" and exited 0. An instrument whose ratio is 1 by
// construction, inside the tool built to refuse exactly that shape.
//
// These spawn the real CLI, because the defect was in the CLI's exit logic, not in `corpusReport`.
const verifyCli = (extractionsDoc) => {
  const dir = makeTempDir("corpus-cli-");
  const f = join(dir, "extractions.json");
  writeFileSync(f, JSON.stringify(extractionsDoc));
  // cwd in the temp dir: --verify records frame-roots.json under the cwd, never the repo's own var/.
  return spawnSync(process.execPath, [CORPUS_CLI, "--verify", "--extractions", f], {
    windowsHide: true,
    cwd: dir,
    encoding: "utf8",
  });
};

test("EXIT: zero registered clips is UNVERIFIABLE (2), never a pass", () => {
  const r = verifyCli({});
  assert.equal(r.status, EXIT.unverifiable, `expected 2, got ${r.status}: ${r.stdout}${r.stderr}`);
  assert.notEqual(r.status, EXIT.pass, "nothing checked must never read as everything passed");
  const all = `${r.stdout}${r.stderr}`;
  assert.match(all, /UNVERIFIABLE/);
  assert.match(all, /0 clip\(s\) are registered/);
  assert.match(all, /cannot fail and is not a pass/);
  // The old wording is the thing being retired: it must not appear on a zero-clip run.
  assert.ok(
    !/every clip's canonical sweep resolves/.test(all),
    "the old vacuous verdict line must be gone",
  );
});

test("EXIT: a REGISTERED clip that does not resolve still FAILS (1) — the deliberate behaviour survives", () => {
  // The zero-clip branch is deliberately placed AFTER the failure branch, so a real finding about a
  // real clip keeps failing. This is the test that would catch someone "fixing" the vacuous pass by
  // making the whole check lenient.
  const one = Object.fromEntries(Object.entries(EXTRACTIONS).slice(0, 1));
  const r = verifyCli(one);
  assert.equal(r.status, EXIT.fail, `expected 1, got ${r.status}: ${r.stdout}${r.stderr}`);
  assert.match(`${r.stdout}${r.stderr}`, /do not resolve/);
});
