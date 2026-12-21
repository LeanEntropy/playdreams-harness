// THE S2 SUITE for `/read-video`: the record, its refusals, and the D4 verdict merge.
//
// EVERY CHECK IS SHOWN FIRING ON THE BAD SHAPE AND PASSING ON THE REPAIRED ONE, because a refusal
// nobody has seen refuse is a refusal nobody has tested.
//
// NO ffmpeg, NO video, NO network. `init` needs a real file to hash, so the suite writes a few bytes
// and calls them a clip — nothing in S2 decodes one.
//
// ONE PROPERTY OF THE FIXTURE IS STATED RATHER THAN WORKED AROUND: `isVolatileRoot`
// (`reference-corpus.mjs:74`) grades ANY path under `os.tmpdir()` volatile, so a read built in a
// temp directory can never reach a whole-read `pass` — its citations resolve from a root that dies
// with the session, which D5 says is `unverifiable` and never a pass. That is the tool being
// correct, not the test being weak, and the last test in the CLI block asserts it explicitly so the
// unreachable branch is visible instead of missing.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { makeTempDir } from "./lib/test-tmp.mjs";
import { ENFORCING_SCHEMA } from "./reference-measurements.mjs";
import { main } from "./video-read.mjs";
import { BOOLEANS, FLAGS, parseArgv } from "./video-read-argv.mjs";
import { checkPlanVerdict } from "./video-read-check-plan.mjs";
import { isNormalRenderState } from "./video-read-frame.mjs";
import {
  acquireReadLock,
  BASIS_FILES,
  basisFor,
  containedPath,
  contains,
  deriveClipId,
  idProblems,
  releaseReadLock,
  VideoReadError,
} from "./video-read-primitives.mjs";
import {
  BUILD_TYPES,
  CAPS,
  capProblems,
  capsUnchecked,
  gapJoin,
  newRecord,
  parseRateArg,
  parseSpansArg,
  projectedFrames,
  provenanceProblems,
} from "./video-read-record.mjs";

const tmp = (tag) => makeTempDir(`pd-video-read-${tag}-`);

// A read whose DIRECTORY BASENAME is the clip id (so `basename(readRoot)` matches the `READ:` token),
// seeded with a valid single-measurement ledger so a cited M-001 resolves.
function seedPlanRead(id) {
  const root = path.join(tmp(`plan-${id}`), id);
  mkdirSync(root, { recursive: true });
  writeFileSync(
    path.join(root, "read.json"),
    JSON.stringify({ schemaVersion: 1, clipId: id, validations: [], handoffs: [] }),
  );
  writeFileSync(
    path.join(root, "measurements.json"),
    JSON.stringify({
      schemaVersion: 2,
      measurements: [
        {
          id: "M-001",
          what: "HUD band top",
          value: 120,
          kind: "layout",
          aspect: "20:9",
          resolution: "1080x2400",
          citation: { clip: "clip1", frame: 2661, extraction: "clip1-native-30fps", fps: 30 },
          evidenceImage: "evidence/M-001.png",
        },
      ],
    }),
  );
  return root;
}

test("two reads with overlapping M-001: each block is graded only against its own read", () => {
  const readA = seedPlanRead("clip-a");
  const readB = seedPlanRead("clip-b");
  const readC = seedPlanRead("clip-c"); // exists on disk, but the plan declares no block for it
  try {
    const plan = [
      `READ: clip-a  —  ${readA}`,
      `BASIS: ${basisFor(readA).short}`,
      "the tray uses M-001",
      "NEXT: paste this block into /write-plan",
      "",
      `READ: clip-b  —  ${readB}`,
      `BASIS: ${basisFor(readB).short}`,
      "the tray uses M-001",
      "NEXT: paste this block into /write-plan",
      "",
      "Task: the tray holds 7 slots (M-001 from clip-a)",
    ].join("\n");
    assert.equal(checkPlanVerdict({ readRoot: readA, text: plan }).v.status, "pass");
    assert.equal(checkPlanVerdict({ readRoot: readB, text: plan }).v.status, "pass");
    assert.equal(
      checkPlanVerdict({ readRoot: readC, text: plan }).v.status,
      "unverifiable",
      "an undeclared read is not a dependency",
    );
  } finally {
    for (const r of [readA, readB, readC])
      rmSync(path.dirname(r), { recursive: true, force: true });
  }
});

/**
 * A directory symlink needs elevation on Windows; a JUNCTION does not, and `realpathSync.native`
 * resolves one exactly the same way. So the symlink cases run on all three platforms, and only a box
 * that permits neither skips — a skip here would mean the escape refusal is never seen refusing.
 */
function trySymlink(target, link) {
  for (const type of ["dir", "junction"]) {
    try {
      symlinkSync(target, link, type);
      return true;
    } catch {}
  }
  return false;
}

const throws = (fn, re) =>
  assert.throws(fn, (e) => {
    assert.ok(
      e instanceof VideoReadError,
      `expected a VideoReadError, got ${e?.name}: ${e?.message}`,
    );
    assert.match(e.message, re);
    return true;
  });

// ── identifiers (§6) ─────────────────────────────────────────────────────────

test("a kebab-case ASCII id is legal", () => {
  for (const id of ["clip-01", "a", "level-860-clear", "x9", "a-1-b-2"])
    assert.deepEqual(idProblems(id, "id"), [], id);
});

test("every illegal id shape is refused, and each for its own reason", () => {
  // The underscore case is the load-bearing one: the frame filename uses `__` as its FIELD
  // separator, so an underscore in a clip id makes the name ambiguous to the filename parse.
  for (const id of [
    "clip_01",
    "clip.01",
    "clip/01",
    "clip\\01",
    "clip:01",
    "Clip-01",
    "1clip",
    "clip-",
    "-clip",
    "clip--01",
    "clíp",
  ])
    assert.equal(idProblems(id, "id").length, 1, `${id} should be refused`);
  assert.equal(idProblems("", "id").length, 1);
  assert.equal(idProblems(null, "id").length, 1);
  assert.match(idProblems("a".repeat(65), "id")[0], /65 characters/);
  assert.deepEqual(idProblems("a".repeat(64), "id"), []);
});

test("the default clip id is derived from the basename, and an underivable one is refused rather than repaired", () => {
  assert.equal(deriveClipId("/x/My Clip 01.mp4"), "my-clip-01");
  assert.equal(deriveClipId("C:\\vids\\clip_02.MOV"), "clip-02");
  // A leading digit would be mistakable for a frame index, so it is prefixed rather than dropped.
  assert.equal(deriveClipId("2024.mp4"), "clip-2024");
  // Nothing survives the ASCII filter: null, so the caller says "pass --clip-id".
  assert.equal(deriveClipId("/x/日本語.mp4"), null);
  assert.equal(deriveClipId("/x/---.mp4"), null);
});

// ── containment (D2) ─────────────────────────────────────────────────────────

test("containedPath accepts the read root, its children, and paths that do not exist yet", () => {
  const root = tmp("contain");
  assert.equal(containedPath(root, "."), path.resolve(containedPath(root, ".")));
  assert.ok(containedPath(root, "frames").endsWith(`${path.sep}frames`));
  // The path a child process is ABOUT TO CREATE has to be decidable before the spawn.
  assert.ok(containedPath(root, "layout-work/analysis/cfr.mp4").includes("cfr.mp4"));
  assert.ok(contains(root, "frames"));
  rmSync(root, { recursive: true, force: true });
});

test("containedPath refuses a path outside the read root, lexically", () => {
  const root = path.join(tmp("contain-out"), "read");
  mkdirSync(root, { recursive: true });
  throws(() => containedPath(root, ".."), /OUTSIDE the read directory/);
  throws(() => containedPath(root, "../canary"), /OUTSIDE the read directory/);
  throws(() => containedPath(root, path.join(tmpdir(), "elsewhere")), /OUTSIDE the read directory/);
  assert.equal(contains(root, "../canary"), false);
  throws(() => containedPath(null, "frames"), /no read root supplied/);
});

test("containedPath refuses a SYMLINK that escapes the read root — before any child spawns", (t) => {
  const base = tmp("contain-link");
  const root = path.join(base, "read");
  const canary = path.join(base, "canary");
  mkdirSync(root, { recursive: true });
  mkdirSync(canary, { recursive: true });
  if (!trySymlink(canary, path.join(root, "work")))
    return t.skip("unprivileged symlink creation unavailable on this box");
  throws(() => containedPath(root, "work"), /symlink escape|link redirects it/);
  assert.equal(contains(root, "work"), false);
  rmSync(base, { recursive: true, force: true });
});

test("containedPath refuses a link that stays INSIDE the root but redirects to another child", (t) => {
  const root = path.join(tmp("contain-inner"), "read");
  mkdirSync(path.join(root, "real"), { recursive: true });
  if (!trySymlink(path.join(root, "real"), path.join(root, "alias")))
    return t.skip("unprivileged symlink creation unavailable on this box");
  // Conservative, and deliberately so: a --work pointing at an alias is a recursive delete aimed
  // somewhere other than where it reads.
  throws(() => containedPath(root, "alias"), /link redirects it/);
});

test("a SYMLINKED ANCESTOR of the read root is irrelevant — the macOS /var case the design's letter would refuse", (t) => {
  // This is the departure recorded in `containedPath`'s doc comment. On macOS `os.tmpdir()` is
  // itself reached through a symlink, so comparing realpathed ABSOLUTE forms would refuse every
  // path in this very suite. The relative-form comparison must not.
  const base = tmp("contain-ancestor");
  const real = path.join(base, "real");
  mkdirSync(path.join(real, "read"), { recursive: true });
  if (!trySymlink(real, path.join(base, "link")))
    return t.skip("unprivileged symlink creation unavailable on this box");
  const root = path.join(base, "link", "read");
  assert.ok(
    contains(root, "frames"),
    "a read root reached through a symlinked ancestor must still contain its own children",
  );
  assert.ok(containedPath(root, "frames").endsWith(`${path.sep}frames`));
});

// ── the exclusive-run lock (§6) ──────────────────────────────────────────────

test("a second run on one clip id is REFUSED with the holder's pid, never queued", () => {
  const root = tmp("lock");
  const lock = acquireReadLock(root);
  assert.ok(existsSync(lock));
  throws(() => acquireReadLock(root), /refused rather than queued/);
  throws(() => acquireReadLock(root), new RegExp(`"pid":${process.pid}`));
  releaseReadLock(lock);
  // Released: the next run takes it cleanly.
  const again = acquireReadLock(root);
  assert.ok(existsSync(again));
  releaseReadLock(again);
});

test("a lock left behind by a killed process is broken once it is stale, not honoured forever", () => {
  const root = tmp("lock-stale");
  const lock = acquireReadLock(root);
  const old = Date.now() / 1000 - 120;
  utimesSync(lock, old, old);
  const notes = [];
  const again = acquireReadLock(root, (l) => notes.push(l));
  assert.equal(notes.length, 1);
  assert.match(notes[0], /broke a stale read lock/);
  releaseReadLock(again);
});

// ── the basis hash (D8 step 1) ───────────────────────────────────────────────

test("the basis hash covers the six records in a FIXED order, and a missing file hashes as absent", () => {
  const root = tmp("basis");
  const b0 = basisFor(root);
  assert.deepEqual(Object.keys(b0.files), [...BASIS_FILES]);
  assert.ok(BASIS_FILES.every((f) => b0.files[f] === "absent"));
  assert.equal(b0.short, b0.hash.slice(0, 12));
  // Stable across calls…
  assert.equal(basisFor(root).hash, b0.hash);
  // …and the APPEARANCE of a record moves it, so an absence is part of the basis rather than invisible.
  writeFileSync(path.join(root, "spans.json"), '{"schemaVersion":1,"spans":[]}\n');
  const b1 = basisFor(root);
  assert.notEqual(b1.hash, b0.hash);
  assert.notEqual(b1.files["spans.json"], "absent");
});

test("appending to validations[] or handoffs[] does NOT move the basis hash — otherwise the hand-off could never be emitted", () => {
  // The circularity the design leaves unresolved: `read.json` is IN the basis and `validate` writes
  // into it, so hashing its raw bytes would make every recorded validation stale on the turn it was
  // recorded, and D8 step 2's "a validate recorded against THIS hash" would be unsatisfiable.
  const root = tmp("basis-append");
  const file = path.join(root, "read.json");
  const doc = { schemaVersion: 1, clipId: "clip-01", validations: [], handoffs: [] };
  writeFileSync(file, JSON.stringify(doc, null, 2));
  const before = basisFor(root).hash;

  doc.validations.push({ basisHash: before, status: "pass", checked: 1, of: 1, at: "now" });
  doc.handoffs.push({ file: "handoffs/x.txt" });
  writeFileSync(file, JSON.stringify(doc, null, 2));
  assert.equal(basisFor(root).hash, before, "the two append-only logs are stripped before hashing");

  // Everything ELSE in read.json still moves it.
  doc.clipId = "clip-02";
  writeFileSync(file, JSON.stringify(doc, null, 2));
  assert.notEqual(basisFor(root).hash, before);
});

// ── the declared basis and the caps (D7) ─────────────────────────────────────

test("the three basis flags are parsed strictly and never defaulted", () => {
  assert.equal(parseRateArg("native", "fps"), "native");
  assert.equal(parseRateArg("29.97", "fps"), 29.97);
  for (const v of ["0", "-1", "auto", "", undefined, "NaN"])
    throws(() => parseRateArg(v, "fps"), /must be a positive number or "native"/);

  assert.deepEqual(parseSpansArg("whole"), { raw: "whole", whole: true, spans: null });
  assert.deepEqual(parseSpansArg("0:10,20:30.5").spans, [
    { startS: 0, endS: 10 },
    { startS: 20, endS: 30.5 },
  ]);
  assert.throws(() => parseSpansArg("10:5"), /end must exceed its start/);
  assert.throws(() => parseSpansArg("0-10"), /wants <start>:<end>/);
  throws(() => parseSpansArg(""), /--spans is REQUIRED/);
});

test("the cap arithmetic breaches on projected frames, on duration and on size", () => {
  const spans = [
    { startS: 0, endS: 100 },
    { startS: 200, endS: 300 },
  ];
  assert.equal(projectedFrames(spans, 30), 6000);
  assert.equal(
    projectedFrames(spans, null),
    null,
    "an unresolved --fps native cannot be projected",
  );
  assert.equal(
    projectedFrames(null, 30),
    null,
    "--spans whole cannot be projected before the probe",
  );

  assert.deepEqual(capProblems({ bytes: 10, durationS: 60, spans, fps: 30 }), []);
  const frames = capProblems({ spans, fps: 200 })[0];
  assert.match(
    frames,
    /projected frames = \(100-0\) \+ \(300-200\) x 200fps = 40000, over --max-frames 20000/,
  );
  assert.match(capProblems({ durationS: 2000 })[0], /over --max-duration 1800s/);
  assert.match(capProblems({ bytes: CAPS.maxBytes + 1 })[0], /over the 4294967296-byte hard cap/);
});

test("a cap breach names ONE remedy — narrow the spans — and never suggests lowering the rate", () => {
  // Lowering --fps is not a way to fit under a disk budget; it changes what the read is CAPABLE of
  // finding, which is how a 1 fps dump comes to conclude a 1.96 s title screen does not exist.
  for (const p of capProblems({
    bytes: CAPS.maxBytes + 1,
    durationS: 9999,
    spans: [{ startS: 0, endS: 9999 }],
    fps: 60,
  })) {
    assert.match(p, /narrow --spans/i);
    assert.match(p, /Do NOT lower --fps/);
  }
});

test("a cap that cannot be computed yet is reported UNCHECKED rather than passed", () => {
  assert.deepEqual(capsUnchecked({ durationS: 12, spans: [{ startS: 0, endS: 1 }], fps: 30 }), []);
  const u = capsUnchecked({ durationS: null, spans: null, fps: null });
  assert.equal(u.length, 2);
  assert.match(u[0], /source duration/);
  assert.match(u[1], /projected frame count/);
});

// ── provenance (D10b) ────────────────────────────────────────────────────────

const goodSource = () => ({
  resolution: "1080x2340",
  aspect: "20:9",
  captureDevice: "Pixel 7",
  buildType: "shipped",
  exclusions: [],
});

test("a complete per-clip provenance intake has no problems", () => {
  assert.deepEqual(provenanceProblems(goodSource()), []);
});

test("every provenance field is required, and buildType must be TYPED even when it is unknown", () => {
  for (const k of ["resolution", "aspect", "captureDevice"]) {
    const s = goodSource();
    s[k] = null;
    assert.equal(provenanceProblems(s).length, 1, k);
    assert.match(provenanceProblems(s)[0], new RegExp(`source\\.${k}`));
  }
  for (const bt of BUILD_TYPES)
    assert.deepEqual(provenanceProblems({ ...goodSource(), buildType: bt }), []);
  for (const bt of [null, "", "release", "UNKNOWN"])
    assert.match(
      provenanceProblems({ ...goodSource(), buildType: bt })[0],
      /buildType must be one of/,
    );
  assert.match(provenanceProblems({ ...goodSource(), exclusions: null })[0], /must be an array/);
  assert.deepEqual(provenanceProblems(null), ["read.json carries no source block"]);
});

test("a named exclusion owes its box, its evidence and who decided it", () => {
  // The failure this is for: a debug capture's LVL/LVLS selector disc, read as real UI, becomes a
  // game object for something the game does not have.
  const s = {
    ...goodSource(),
    exclusions: [{ id: "lvl-selector", box: null, evidence: "", decidedBy: "civi" }],
  };
  const p = provenanceProblems(s);
  assert.equal(p.length, 2);
  assert.match(p.join(" "), /missing "box"/);
  assert.match(p.join(" "), /missing "evidence"/);
  assert.deepEqual(
    provenanceProblems({
      ...goodSource(),
      exclusions: [
        {
          id: "lvl-selector",
          box: [0.1, 0.2, 0.1, 0.05],
          evidence: "never activated in 4643 frames",
          decidedBy: "civi",
        },
      ],
    }),
    [],
  );
});

// ── the gap join (D3, D4) ────────────────────────────────────────────────────

const gap = (over = {}) => ({
  id: "tray-capacity",
  question: "what is the holding row's capacity?",
  limitKind: "coverage",
  remedy: "film the holding row filling up",
  disposition: "open",
  ...over,
});
const meas = (over = {}) => ({ id: "M-001", what: "tray slot count", kind: "count", ...over });
const join = (ms, gs) => gapJoin({ measurements: ms }, { gaps: gs });

test("a gap id is well-formed and unique, or the join fails", () => {
  assert.deepEqual(join([], [gap()]).problems, []);
  assert.match(join([], [gap({ id: "Tray_Capacity" })]).problems[0], /not a legal id/);
  assert.match(join([], [gap({ id: undefined })]).problems[0], /no id/);
  const dup = join([], [gap(), gap({ question: "another" })]).problems;
  assert.equal(dup.length, 1);
  assert.match(dup[0], /duplicate gap id "tray-capacity"/);
});

test("a measurement may NOT carry the id of a gap that is not supplied", () => {
  // "This is unresolved" and "here is the number" are contradictory claims about one subject.
  for (const d of ["open", "requested", "declined-by-user", "no-further-footage-possible"]) {
    const p = join([meas({ gapId: "tray-capacity" })], [gap({ disposition: d })]).problems;
    assert.equal(p.length, 1, d);
    assert.match(p[0], /only "supplied" resolves a gap/);
  }
  assert.deepEqual(
    join([meas({ gapId: "tray-capacity" })], [gap({ disposition: "supplied" })]).problems,
    [],
  );
});

test("a NOT-APPLICABLE gap BLOCKS its subject — it is not deleted, and no measurement may carry it", () => {
  const na = gap({
    notApplicable: true,
    notApplicableBecause: "this game has no holding row",
    disposition: "supplied",
  });
  const r = join([meas({ gapId: "tray-capacity" })], [na]);
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /a NOT-APPLICABLE gap/);
  // The row STAYS in the census. Dropping it would make a read that answered nothing and a read
  // that answered everything print the same line.
  assert.equal(r.gaps.length, 1);
  assert.equal(r.notApplicable.length, 1);
  assert.equal(r.open.length, 0);
  // And the claim owes its reason.
  assert.match(join([], [gap({ notApplicable: true })]).problems[0], /notApplicableBecause/);
});

test("a gapId naming no gap at all is a fail — a measurement pointing at nothing reads as a resolved question", () => {
  const p = join([meas({ gapId: "no-such-gap" })], [gap()]).problems;
  assert.equal(p.length, 1);
  assert.match(p[0], /names no gap in this read's absence list/);
});

test("a subject renamed to dodge the gapId rule is a FINDING, never a refusal", () => {
  // Token overlap is a heuristic, and a heuristic must not refuse.
  const g = gap({ subjectKind: "count", question: "what is the tray capacity?" });
  const r = join([meas({ what: "tray capacity in slots" })], [g]);
  assert.deepEqual(r.problems, []);
  assert.equal(r.findings.length, 1);
  assert.match(r.findings[0], /shares "tray", "capacity" with unresolved gap "tray-capacity"/);

  // A different KIND does not fire, nor does a supplied gap, nor generic-word overlap alone.
  assert.equal(join([meas({ what: "tray capacity", kind: "layout" })], [g]).findings.length, 0);
  assert.equal(
    join(
      [meas({ what: "tray capacity" })],
      [gap({ subjectKind: "count", disposition: "supplied" })],
    ).findings.length,
    0,
  );
  assert.equal(join([meas({ what: "the size of the board" })], [g]).findings.length, 0);
});

test("subjectKind is drawn from MEASUREMENT_KINDS, not from a fifth invented vocabulary", () => {
  assert.deepEqual(join([], [gap({ subjectKind: "count" })]).problems, []);
  assert.match(join([], [gap({ subjectKind: "tray" })]).problems[0], /subjectKind must be one of/);
});

// ── isNormalRenderState (D10c) ───────────────────────────────────────────────

const LIT = { x: 0, y: 0, w: 1, h: 0.1 };
const frameOf = (fn) => ({ width: 64, height: 64, pixel: (x, y) => fn(x, y) });
const flat = (rgb) => frameOf(() => rgb);
const normal = () => frameOf((x, y) => [(x * 4) % 256, (y * 4) % 256, 128]);

test("a normal frame passes, and the predicate reports what it measured", () => {
  const r = isNormalRenderState(normal(), { litBand: LIT });
  assert.equal(r.ok, true, r.reason);
  assert.equal(typeof r.litLuma, "number");
  assert.equal(r.spread.length, 3);
});

test("a full-screen wash and a fade are refused — the frames a naive emptiness score RANKS HIGHEST", () => {
  // A dark-green transition fade once scored 100% backdrop; another clip's "emptiest board" was the
  // Options panel washing the board green. Both are flat.
  const fade = isNormalRenderState(flat([12, 40, 20]), { litBand: LIT });
  assert.equal(fade.ok, false);
  assert.match(fade.reason, /full-screen wash or fade/);
  assert.equal(
    isNormalRenderState(flat([200, 210, 205]), { litBand: LIT }).ok,
    false,
    "a bright wash too",
  );
});

test("a lit band outside its normal brightness is refused even when the frame is not flat", () => {
  // Only the top band is dimmed; the rest of the frame keeps its variation, so the wash test passes
  // and the BAND test is what fires.
  const dimmedChrome = frameOf((x, y) => (y < 7 ? [1, 1, 1] : [(x * 4) % 256, (y * 4) % 256, 128]));
  const r = isNormalRenderState(dimmedChrome, { litBand: LIT });
  assert.equal(r.ok, false);
  assert.match(r.reason, /lit band's mean luma/);
  // And the band's own recorded range wins over the defaults.
  assert.equal(isNormalRenderState(dimmedChrome, { litBand: { ...LIT, minLuma: 0 } }).ok, true);
});

test("the predicate FAILS CLOSED with no lit band and with no frame — a gate that cannot fail is not one", () => {
  assert.match(isNormalRenderState(normal(), {}).reason, /no litBand supplied/);
  assert.match(
    isNormalRenderState(normal(), { litBand: { x: 0, y: 0, w: 1 } }).reason,
    /no litBand supplied/,
  );
  assert.match(isNormalRenderState(null, { litBand: LIT }).reason, /no frame supplied/);
  assert.match(
    isNormalRenderState({ width: 0, height: 0 }, { litBand: LIT }).reason,
    /no frame supplied/,
  );
});

// ── the record's shape (D6a) ─────────────────────────────────────────────────

test("a new record names both frame grids and leaves them unrun", () => {
  const r = newRecord({ clipId: "clip-01", dir: "d", source: {}, basis: {}, caps: {} });
  assert.deepEqual(r.grids, { sweep: null, layout: null, layoutNative: null });
  assert.deepEqual(r.steps, {}, "resume is by COMPLETED STEP, never by file existence");
  assert.deepEqual(r.validations, []);
  assert.deepEqual(r.handoffs, []);
  assert.equal(r.frameDigests, null);
});

// ── the CLI ──────────────────────────────────────────────────────────────────

const silence = () => {
  const out = [];
  const { log, error } = console;
  console.log = (...a) => out.push(a.join(" "));
  console.error = (...a) => out.push(a.join(" "));
  return {
    out,
    restore: () => {
      console.log = log;
      console.error = error;
    },
  };
};

function run(argv) {
  const cap = silence();
  try {
    const r = main(argv);
    return { ...r, out: cap.out.join("\n") };
  } finally {
    cap.restore();
  }
}

/** A project root with a fake clip in it. Nothing in S2 decodes the bytes; `init` only hashes them. */
function project(tag, bytes = "clip bytes") {
  const root = tmp(tag);
  const video = path.join(root, "gameplay.mp4");
  writeFileSync(video, bytes);
  return { root, video, readDir: path.join(root, ".playdreams/var/video-reads/gameplay") };
}

const initArgs = (p, extra = []) => [
  "init",
  "--root",
  p.root,
  "--video",
  p.video,
  "--fps",
  "30",
  "--width",
  "native",
  "--spans",
  "0:10",
  ...extra,
];

test("init writes EMPTY ledgers at the right schema versions, and never seeds them from a template", () => {
  const p = project("init");
  assert.equal(run(initArgs(p)).code, 0);
  const spans = JSON.parse(readFileSync(path.join(p.readDir, "spans.json"), "utf8"));
  const meas = JSON.parse(readFileSync(path.join(p.readDir, "measurements.json"), "utf8"));
  assert.deepEqual(spans, { schemaVersion: 1, spans: [] });
  assert.deepEqual(meas, { schemaVersion: ENFORCING_SCHEMA, measurements: [] });
  assert.equal(
    meas.schemaVersion,
    2,
    "a ledger created new has no legacy to migrate and gets no audit ramp",
  );
  // The templates' fabricated example rows are nowhere near the ledger.
  assert.equal(JSON.stringify(spans).includes("level-"), false);
  assert.equal(JSON.stringify(meas).includes("M-001"), false);
  const rec = JSON.parse(readFileSync(path.join(p.readDir, "read.json"), "utf8"));
  assert.equal(rec.basis.fps, 30);
  assert.equal(rec.caps.projectedFrames, 300);
  assert.ok(
    !existsSync(path.join(p.readDir, "absence-list.json")),
    "the absence list is authored, not seeded",
  );
  assert.ok(
    !existsSync(path.join(p.readDir, ".read.lock")),
    "the lock is released when the run ends",
  );
});

test("validate on a freshly-initialized read is UNVERIFIABLE — extracted, nothing measured yet", () => {
  // Not a pass (nothing was measured) and not a fail (nothing is wrong). This is the honest third
  // state, and it is the state every read starts in.
  const p = project("init-validate");
  run(initArgs(p));
  const r = run(["validate", "--dir", p.readDir]);
  assert.equal(r.v.status, "unverifiable");
  assert.equal(r.code, 2);
  assert.match(r.v.reason, /holds no measurement — extracted, nothing measured yet/);
  assert.match(r.v.reason, /no absence-list\.json/);
});

test("validate records its verdict against the basis hash, and the hash survives the recording", () => {
  const p = project("init-record");
  run(initArgs(p));
  const before = basisFor(p.readDir).hash;
  run(["validate", "--dir", p.readDir]);
  run(["validate", "--dir", p.readDir]);
  const rec = JSON.parse(readFileSync(path.join(p.readDir, "read.json"), "utf8"));
  assert.equal(rec.validations.length, 2);
  assert.equal(rec.validations[0].basisHash, before);
  assert.equal(
    rec.validations[1].basisHash,
    before,
    "D8 step 2 needs a validate bound to the CURRENT basis",
  );
  assert.equal(basisFor(p.readDir).hash, before);
});

test("the three basis flags are REQUIRED, and a missing video is `absent` rather than `fail`", () => {
  const p = project("init-flags");
  for (const drop of ["--fps", "--width", "--spans"]) {
    const argv = initArgs(p);
    const i = argv.indexOf(drop);
    argv.splice(i, 2);
    const r = run(argv);
    assert.equal(r.code, 1, drop);
    assert.match(r.v.detail, new RegExp(`\\${drop} is REQUIRED`));
  }
  const missing = run([
    "init",
    "--root",
    p.root,
    "--video",
    path.join(p.root, "nope.mp4"),
    "--fps",
    "30",
    "--width",
    "native",
    "--spans",
    "0:1",
  ]);
  assert.equal(missing.code, 3);
  assert.equal(missing.v.status, "absent");
});

test("init refuses an illegal clip id, an undeclarable one, a bad build type and a cap breach", () => {
  const p = project("init-refusals");
  assert.match(run(initArgs(p, ["--clip-id", "my_clip"])).v.detail, /not a legal id/);
  assert.match(
    run(initArgs(p, ["--build-type", "release"])).v.detail,
    /--build-type must be one of/,
  );
  const over = run([
    "init",
    "--root",
    p.root,
    "--video",
    p.video,
    "--fps",
    "60",
    "--width",
    "native",
    "--spans",
    "0:1000",
  ]);
  assert.equal(over.code, 1);
  assert.match(over.v.detail, /over --max-frames 20000/);
  // A basename that kebab-cases to nothing is refused, never repaired.
  const odd = path.join(p.root, "日本語.mp4");
  writeFileSync(odd, "x");
  assert.match(
    run([
      "init",
      "--root",
      p.root,
      "--video",
      odd,
      "--fps",
      "30",
      "--width",
      "native",
      "--spans",
      "0:1",
    ]).v.detail,
    /kebab-cases to no legal clip id/,
  );
});

test("one clip id over DIFFERENT footage is refused; over the same footage it is a re-read that preserves an authored ledger", () => {
  const p = project("init-collision", "first bytes");
  assert.equal(run(initArgs(p)).code, 0);
  // An author has since written a span into the ledger.
  const spansFile = path.join(p.readDir, "spans.json");
  writeFileSync(spansFile, JSON.stringify({ schemaVersion: 1, spans: [{ id: "level-one" }] }));

  writeFileSync(p.video, "DIFFERENT bytes");
  const clash = run(initArgs(p));
  assert.equal(clash.code, 1);
  assert.match(clash.v.detail, /already names DIFFERENT footage/);

  writeFileSync(p.video, "first bytes");
  assert.equal(run(initArgs(p)).code, 0, "same bytes, same id: a re-read");
  assert.equal(
    JSON.parse(readFileSync(spansFile, "utf8")).spans.length,
    1,
    "a re-read must never wipe an authored ledger",
  );
});

test("a re-read under a CHANGED basis resets the steps and both grids — they were produced under the old one", () => {
  const p = project("init-rebase");
  run(initArgs(p));
  const file = path.join(p.readDir, "read.json");
  const rec = JSON.parse(readFileSync(file, "utf8"));
  rec.steps = { sweep: { status: "complete" } };
  rec.grids.sweep = { fpsExtraction: 30 };
  writeFileSync(file, JSON.stringify(rec, null, 2));

  const r = run([...initArgs(p).slice(0, -1), "0:20"]);
  assert.equal(r.code, 0);
  assert.match(r.out, /the declared basis CHANGED/);
  const after = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(after.steps, {});
  assert.deepEqual(after.grids, { sweep: null, layout: null, layoutNative: null });
});

test("validate is `absent` when the read, or a ledger the read DECLARED, is not there", () => {
  const p = project("validate-absent");
  const empty = run(["validate", "--dir", path.join(p.root, "nothing-here")]);
  assert.equal(empty.code, 3);
  assert.match(empty.v.reason, /holds no read\.json/);

  run(initArgs(p));
  rmSync(path.join(p.readDir, "measurements.json"));
  const gone = run(["validate", "--dir", p.readDir]);
  assert.equal(gone.code, 3);
  assert.match(gone.v.reason, /is missing — init declared it/);
});

test("ONE open gap makes the whole read unverifiable, and the tally never hides it", () => {
  // Structural, not arithmetic: one `unverifiable()` per open gap, merged. The alternative — gaps in
  // the DENOMINATOR — renders `[V] pass 2 of 3` and hands off.
  const p = project("gap-open");
  run(initArgs(p));
  writeAbsence(p.readDir, [gap()]);
  const r = run(["validate", "--dir", p.readDir]);
  assert.equal(r.v.status, "unverifiable");
  assert.equal(r.code, 2);
  assert.match(r.v.reason, /gap "tray-capacity" \[coverage\] is open \(open\)/);
  assert.match(
    r.out,
    /productionMayStart=false/,
    "absenceVerdict's advisory state is printed verbatim",
  );
});

test("a measurement carrying an unresolved gap's id is a FAIL, and the reason survives the merge", () => {
  const p = project("gap-conflict");
  run(initArgs(p));
  writeAbsence(p.readDir, [gap()]);
  writeFileSync(
    path.join(p.readDir, "measurements.json"),
    JSON.stringify({
      schemaVersion: 2,
      measurements: [meas({ gapId: "tray-capacity", value: 4 })],
    }),
  );
  const r = run(["validate", "--dir", p.readDir]);
  assert.equal(r.v.status, "fail");
  assert.equal(r.code, 1);
  assert.match(r.v.detail, /only "supplied" resolves a gap/);
});

test("a malformed absence list fails the read rather than being skipped", () => {
  const p = project("gap-malformed");
  run(initArgs(p));
  // No screens, no families, no sweepFps, no extraction — every one of absenceVerdict's own refusals.
  writeFileSync(path.join(p.readDir, "absence-list.json"), JSON.stringify({ gaps: [gap()] }));
  const r = run(["validate", "--dir", p.readDir]);
  assert.equal(r.v.status, "fail");
  assert.match(r.v.detail, /screens\[\] is empty/);
  assert.match(r.v.detail, /sweepFps is not recorded/);
});

test("a read whose frames could only live in a temp tree can never reach `pass` — and that is the tool being right", () => {
  // `isVolatileRoot` grades anything under os.tmpdir() volatile, so every citation in this suite's
  // fixtures resolves from a root that dies with the session. D5: volatile is `unverifiable`, never
  // a pass. The whole-read `pass` branch is therefore unreachable from a temp fixture BY DESIGN, and
  // this asserts that rather than leaving the gap silent.
  const p = project("volatile");
  run(initArgs(p));
  writeAbsence(p.readDir, []);
  const r = run(["validate", "--dir", p.readDir]);
  assert.notEqual(r.v.status, "pass");
  assert.equal(r.v.status, "unverifiable");
});

function writeAbsence(readDir, gaps) {
  const citation = { clip: "gameplay", frame: 1, extraction: "e", fps: 30 };
  writeFileSync(
    path.join(readDir, "absence-list.json"),
    JSON.stringify({
      schemaVersion: 1,
      sweepFps: 30,
      extraction: "e",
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
      gaps,
    }),
  );
}

// ── clean (§6) ───────────────────────────────────────────────────────────────

test("clean --work removes the regenerable scratch and nothing else", () => {
  const p = project("clean-work");
  run(initArgs(p));
  for (const d of ["layout-work", "layout-work-native", "spans-work", ".staging"])
    mkdirSync(path.join(p.readDir, d, "inner"), { recursive: true });
  writeFileSync(path.join(p.readDir, "frames", "a.png"), "x");

  const r = run(["clean", "--root", p.root, "--dir", p.readDir, "--work"]);
  assert.equal(r.code, 0);
  for (const d of ["layout-work", "layout-work-native", "spans-work", ".staging"])
    assert.equal(existsSync(path.join(p.readDir, d)), false, d);
  assert.ok(existsSync(path.join(p.readDir, "frames", "a.png")));
  assert.ok(existsSync(path.join(p.readDir, "read.json")));
});

test("clean --frames leaves the records, and clean --all removes the read", () => {
  const p = project("clean-frames");
  run(initArgs(p));
  writeFileSync(path.join(p.readDir, "frames", "a.png"), "x");
  run(["clean", "--root", p.root, "--dir", p.readDir, "--frames"]);
  assert.equal(existsSync(path.join(p.readDir, "frames")), false);
  assert.ok(
    existsSync(path.join(p.readDir, "read.json")),
    "the records stay; the sweep grades regenerable",
  );

  run(["clean", "--root", p.root, "--dir", p.readDir, "--all"]);
  assert.equal(existsSync(p.readDir), false);
});

test("clean refuses a directory outside the project's video-reads tree, and refuses to guess", () => {
  const p = project("clean-refuse");
  run(initArgs(p));
  const outside = path.join(p.root, "not-a-read");
  mkdirSync(outside, { recursive: true });
  const r = run(["clean", "--root", p.root, "--dir", outside, "--all"]);
  assert.equal(r.code, 1);
  assert.match(r.v.detail, /OUTSIDE the read directory/);
  assert.ok(existsSync(outside), "and it is still there");

  assert.match(
    run(["clean", "--root", p.root, "--dir", p.readDir]).v.detail,
    /clean needs one of --work/,
  );
  assert.equal(
    run([
      "clean",
      "--root",
      p.root,
      "--dir",
      path.join(p.root, ".playdreams/var/video-reads/ghost"),
      "--all",
    ]).code,
    3,
  );
});

// ── template ─────────────────────────────────────────────────────────────────

test("template prints to stdout with a warning, and writes nothing", () => {
  const p = project("template");
  run(initArgs(p));
  const before = statSync(path.join(p.readDir, "measurements.json")).size;
  const r = run(["template", "measurement"]);
  assert.equal(r.code, 0);
  assert.match(r.out, /never seed a ledger with one/);
  assert.match(r.out, /deliberately INVALID/);
  assert.match(r.out, /EXAMPLES FROM ANOTHER GAME/);
  assert.match(r.out, /"M-001"/);
  assert.equal(statSync(path.join(p.readDir, "measurements.json")).size, before);
});

test("template with no argument prints all three, and an unknown kind is refused", () => {
  const r = run(["template"]);
  for (const k of ["// measurement", "// span", "// gap"]) assert.ok(r.out.includes(k), k);
  assert.match(run(["template", "layout"]).v.detail, /wants one of measurement \| span \| gap/);
});

// ── the command surface ──────────────────────────────────────────────────────

test("an unknown subcommand and an unknown flag are refusals, not silent no-ops", () => {
  // Not `handoff`: S6 made that a real subcommand, and a placeholder that becomes real turns this
  // into an assertion about a missing `--dir`.
  assert.match(run(["measure"]).v.detail, /wants one of init \| validate \| clean \| template/);
  assert.equal(run([]).code, 1);
  const p = project("flags");
  assert.match(
    run([...initArgs(p), "--registry", "x"]).v.detail,
    /unknown flag --registry for "init"/,
  );
  assert.match(run(["validate", "--dir"]).v.detail, /--dir needs a value/);
});

test("--help prints the synopsis and exits 0 — it is not an unknown subcommand", () => {
  // S7 made the tool user-facing, and `--help` is the flag a first-time user types first. Until
  // then it fell into the refusal branch above and exited 1, which teaches them the tool is broken.
  for (const flag of ["--help", "-h", "help"]) {
    const r = run([flag]);
    assert.equal(r.code, 0, flag);
    assert.equal(r.v, null, flag);
    for (const cmd of Object.keys(FLAGS))
      assert.ok(r.out.includes(`video-read.mjs ${cmd}`), `${flag} lists ${cmd}`);
  }
});

// ── the flag table: booleans are per-subcommand, exactly like the value flags ─

test("the boolean table names, per subcommand, the booleans that subcommand's BODY reads", () => {
  // It used to be ONE global set, so every boolean was legal in all eight subcommands and read by
  // one — `handoff --force`, `check-plan --all` and `validate --write` parsed, set a key nobody
  // looks at, and exited on a run that did nothing they asked. This asserts the table against the
  // bodies: `run` reads `--force` (`runSteps`), `clean` reads `--work`/`--frames`/`--all`,
  // `absence` reads `--write`, and the other five read none.
  assert.deepEqual(
    Object.fromEntries(Object.entries(BOOLEANS).map(([cmd, set]) => [cmd, [...set].sort()])),
    {
      init: [],
      validate: [],
      run: ["force"],
      clean: ["all", "frames", "work"],
      absence: ["write"],
      handoff: [],
      "check-plan": [],
      template: [],
    },
  );
  // Both halves of the table must cover the same subcommands, or one of them parses against an
  // `undefined` and the parser throws a TypeError instead of refusing.
  assert.deepEqual(Object.keys(BOOLEANS).sort(), Object.keys(FLAGS).sort());
});

test("each subcommand ACCEPTS its own booleans and REFUSES every other subcommand's, by name", () => {
  const every = [...new Set(Object.values(BOOLEANS).flatMap((s) => [...s]))];
  for (const cmd of Object.keys(BOOLEANS)) {
    for (const flag of every) {
      if (BOOLEANS[cmd].has(flag)) {
        assert.equal(parseArgv(cmd, [`--${flag}`])[flag], true, `${cmd} --${flag}`);
        continue;
      }
      // NAMED in the refusal: to a caller, "accepted and ignored" and "refused" are only different
      // if the message says which flag it was.
      throws(
        () => parseArgv(cmd, [`--${flag}`, "value"]),
        new RegExp(`unknown flag --${flag} for "${cmd}"`),
      );
    }
  }
});

test("a borrowed boolean is a refusal at the CLI too — not a zero exit over work nobody did", () => {
  const p = project("borrowed-booleans");
  assert.equal(run(initArgs(p)).code, 0);
  for (const [argv, flag] of [
    [[...initArgs(p), "--all"], "--all"],
    [["validate", "--dir", p.readDir, "--write"], "--write"],
    [["clean", "--dir", p.readDir, "--force"], "--force"],
    [["template", "span", "--frames"], "--frames"],
  ]) {
    const r = run(argv);
    assert.equal(r.code, 1, argv.join(" "));
    assert.match(r.v.detail, new RegExp(`unknown flag ${flag} `), argv.join(" "));
  }
  // And the ones each of them DOES own still work.
  assert.equal(run(["clean", "--root", p.root, "--dir", p.readDir, "--work"]).code, 0);
});
