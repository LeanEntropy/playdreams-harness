// THE S6 SUITE for `/read-video`: the delivered block, its basis binding, its drift report, and the
// consumer-side `check-plan`.
//
// EVERY REFUSAL IS SHOWN FIRING ON THE BAD SHAPE AND PASSING ON THE REPAIRED ONE, because a refusal
// nobody has seen refuse is a refusal nobody has tested.
//
// NO ffmpeg, NO video, NO network, NO PNG. Everything here is a fixture: a read directory with
// hand-written records, a `validations[]` entry stamped exactly the way `validateRead` stamps one,
// and plain text for a plan.
//
// THE ONE PROPERTY THIS SUITE EXISTS TO PIN DOWN. `read.json` is INSIDE the basis and both `validate`
// and `handoff` append to it, so the binding is circular unless `validations` and `handoffs` are
// stripped before hashing. Two tests assert the strip directly (stamping a validation and storing a
// hand-off must both leave the basis hash untouched), because when that property breaks the symptom
// is not a wrong number — it is a hand-off that refuses forever, and the tempting "fix" is to loosen
// the binding that makes the block worth anything.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { makeTempDir } from "./lib/test-tmp.mjs";
import { main } from "./video-read.mjs";
import { PICKED_MARKERS } from "./video-read-check-plan.mjs";
import { renderHandoff } from "./video-read-handoff.mjs";
import { driftedRecords, utcStamp } from "./video-read-handoff-verdict.mjs";
import { BASIS_FILES, basisFor } from "./video-read-primitives.mjs";
import { loadRecord, saveRecord } from "./video-read-record.mjs";

// ── fixtures ─────────────────────────────────────────────────────────────────

const EXTRACTION = "clip-01@native/30fps/720x1558";

const measurement = (over = {}) => ({
  id: "M-001",
  what: "tray slot count",
  value: 4,
  kind: "count",
  countBearing: false,
  instrument: { of: "the tray band", maximum: "unbounded", why: "the tray is a fixed row" },
  citation: { clip: "clip-01", frame: 870, extraction: EXTRACTION, fps: 30 },
  evidenceImage: "frames/clip-01__native30__f_00870.png",
  ...over,
});

const gap = (over = {}) => ({
  id: "tray-capacity-unfilmed",
  question: "How many slots does the tray hold when full? Absent at 30fps over the sweep.",
  limitKind: "unfilmed",
  remedy: "Footage that fills the tray.",
  disposition: "open",
  ...over,
});

const record = (over = {}) => ({
  schemaVersion: 1,
  clipId: "clip-01",
  dir: ".playdreams/var/video-reads/clip-01",
  what: "the tray and the level layouts",
  basis: { fps: "native", width: "native", raw: "whole", whole: true, spans: null },
  source: {
    path: "/videos/gameplay.mp4",
    sha256: "a".repeat(64),
    bytes: 1024,
    resolution: "1080x2340",
    aspect: "20:9",
    captureDevice: "Pixel 8, screen record",
    buildType: "shipped",
    exclusions: [],
  },
  caps: { durationS: 162 },
  grids: {
    sweep: {
      role: "citation basis",
      extraction: EXTRACTION,
      fpsExtraction: 30,
      fpsNominal: 30,
      fpsAverage: 29.97,
      width: 720,
      height: 1558,
      frameCount: 4860,
      sourceSha256: "b".repeat(64),
      sweepState: "present",
    },
    layout: {
      role: "component boxes only",
      requestedWidth: 240,
      cfrFps: 24,
      analysisFps: 5,
      analysisSize: { w: 240, h: 520 },
      captureSize: { w: 1080, h: 2340 },
      analysisScale: 0.2222,
      crop: { bars: { top: 23, bottom: 16, left: 0, right: 0 }, barPixels: 39 },
      closeRx: 3,
      activityFrac: 0.3,
      counts: { screens: 3, components: 17 },
    },
    layoutNative: {
      role: "comparability re-run — counts only",
      requestedWidth: 1080,
      analysisScale: 1,
      counts: { screens: 3, components: 19 },
      crop: { bars: {}, barPixels: 0 },
    },
  },
  steps: {},
  spanSet: { ok: true, regimes: ["static"], selectedIds: null, refusal: null },
  relatedReads: [],
  frameDigests: { frames: [{ frame: 870, sha256: "c".repeat(64) }] },
  validations: [],
  handoffs: [],
  ...over,
});

const docs = (over = {}) => ({
  spans: {
    schemaVersion: 1,
    spans: [
      {
        id: "level-860-clear",
        clip: "clip-01",
        extraction: EXTRACTION,
        fps: 30,
        fromFrame: 3622,
        toFrame: 6965,
        what: "level 860 from the first ball to the cleared board",
        boundaries: { start: "first ball leaves the muzzle", end: "level-complete banner" },
      },
    ],
  },
  measurements: { schemaVersion: 2, measurements: [measurement()] },
  absence: { sweepFps: 30, extraction: EXTRACTION, gaps: [gap()] },
  ...over,
});

/** A read directory on disk, with the four documents the block renders from. */
function readDir(tag, { rec = record(), d = docs() } = {}) {
  const root = makeTempDir(`pd-handoff-${tag}-`);
  const readRoot = path.join(root, ".playdreams/var/video-reads/clip-01");
  mkdirSync(readRoot, { recursive: true });
  const put = (n, doc) =>
    writeFileSync(path.join(readRoot, n), `${JSON.stringify(doc, null, 2)}\n`);
  put("spans.json", d.spans);
  put("measurements.json", d.measurements);
  put("absence-list.json", d.absence);
  put("extractions.json", { [EXTRACTION]: { clipId: "clip-01", frameCount: 4860 } });
  put("layout.json", { ok: true, screens: [] });
  saveRecord(readRoot, rec);
  return { root, readRoot };
}

/** Stamp a validation EXACTLY the way `validateRead` does: save the record, then hash, then append.
 *  `validations` is stripped from the basis, so the append cannot move the hash it just recorded. */
function stampValidation(readRoot, status, { checked = 3, of = 5 } = {}) {
  const rec = loadRecord(readRoot);
  const b = basisFor(readRoot);
  rec.validations = [
    ...rec.validations,
    { basisHash: b.hash, status, checked, of, at: "2026-08-20T10:00:00.000Z" },
  ];
  saveRecord(readRoot, rec);
  return b;
}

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

const validation = (over = {}) => ({
  basisHash: "z".repeat(64),
  status: "pass",
  checked: 5,
  of: 5,
  at: "2026-08-20T10:00:00.000Z",
  ...over,
});

const block = (over = {}, d = docs()) =>
  renderHandoff("/read/clip-01", record(over), { short: "abc123def456" }, validation(), d);

// ── the block: what it must carry (D6a, D6b, D9, D12) ────────────────────────

test("both grids print on their OWN lines, and neither can be mistaken for the other", () => {
  const lines = block().split("\n");
  const sweep = lines.find((l) => l.startsWith("GRID/sweep:"));
  const layout = lines.find((l) => l.startsWith("GRID/layout:"));
  assert.ok(sweep && layout, "both grids are named");
  assert.match(sweep, /clip-01@native\/30fps\/720x1558 {2}4860 frames @ 30fps {2}720x1558/);
  // D6a rule 4: the LAYOUT line carries analysisSize, analysisScale, cfrFps and the crop bars, so a
  // reader cannot mistake a layout box for a citation.
  assert.match(layout, /cfr 24fps, analysis 5fps at 240x520/);
  const scale = lines.find((l) => l.includes("analysis scale"));
  assert.match(scale, /analysis scale 0\.2222 of capture; crop bars T23 B16 L0 R0/);
  assert.ok(
    lines.some((l) => /do not convert to sweep frames/.test(l)),
    "the two timelines are stated as non-convertible",
  );
});

test("the comparability line names BOTH widths, and says outright that the basis does not cover the second", () => {
  const line = block()
    .split("\n")
    .find((l) => l.startsWith("COMPARABILITY:"));
  assert.match(line, /--width 240 \(scale 0\.2222\) vs native --width 1080/);
  assert.match(line, /disagreement is a finding, never a tie-break/);
  // The recorded open limit: layout-native.json is not one of the six basis records, so the block
  // must not imply a coverage it lacks.
  assert.match(line, /layout-native\.json is NOT in the basis hash/);
});

test("ONE SCALE ONLY carries the skipped re-run's own recorded reason", () => {
  const line = block({
    grids: { ...record().grids, layoutNative: null },
    steps: { layoutNative: { status: "skipped", reason: "over the 2500 Mpx cap" } },
  })
    .split("\n")
    .find((l) => l.startsWith("COMPARABILITY:"));
  assert.match(line, /ONE SCALE ONLY — over the 2500 Mpx cap/);
  assert.match(line, /one measurement of a count is not a count/);
});

test("every OPEN gap appears in UNRESOLVED by its id, and a NOT-APPLICABLE one in its own block", () => {
  const text = block(
    {},
    docs({
      absence: {
        sweepFps: 30,
        extraction: EXTRACTION,
        gaps: [
          gap(),
          gap({
            id: "no-such-shop",
            question: "What does the shop screen hold?",
            notApplicable: true,
            notApplicableBecause: "this game has no shop",
          }),
          gap({ id: "answered-one", disposition: "supplied" }),
        ],
      },
    }),
  );
  const unresolved = text.slice(text.indexOf("UNRESOLVED"), text.indexOf("NOT APPLICABLE"));
  assert.match(unresolved, /tray-capacity-unfilmed {2}\[unfilmed\]/);
  assert.match(unresolved, /remedy: Footage that fills the tray\. {3}disposition: open/);
  assert.ok(!unresolved.includes("no-such-shop"), "a not-applicable gap is not an open one");
  assert.ok(!unresolved.includes("answered-one"), "a supplied gap is closed");
  const na = text.slice(text.indexOf("NOT APPLICABLE"), text.indexOf("ABSENT AT:"));
  // Recorded, not removed: silent inapplicability is indistinguishable from a pass.
  assert.match(na, /no-such-shop {2}What does the shop screen hold\? — this game has no shop/);
});

test('ABSENT AT carries the rate, because "absent" only ever means "absent at the sweep rate"', () => {
  assert.match(
    block(),
    /ABSENT AT: 30fps over clip-01@native\/30fps\/720x1558\. Every "not there" above means "not there at this rate"\./,
  );
});

test("a remainderOnly claim never prints as an initial count, and a two-scale count prints both readings", () => {
  const text = block(
    {},
    docs({
      measurements: {
        schemaVersion: 2,
        measurements: [
          measurement({ id: "M-002", remainderOnly: true, what: "tiles left on the board" }),
          measurement({
            id: "M-003",
            countBearing: true,
            scales: [
              { width: 240, count: 4 },
              { width: 1080, count: 4 },
            ],
          }),
          measurement({ id: "M-004", kind: "timing", what: "ball flight", value: 0.8 }),
        ],
      },
    }),
  );
  assert.match(text, /M-002 {2}tiles left on the board = 4 {3}\[clip-01, f_00870, /);
  assert.match(text, /anchor: remainderOnly — this measures what REMAINED/);
  assert.match(text, /count: 240px=4, 1080px=4 — agreed/);
  // D12: a duration has ONE channel and nothing corroborates an interval.
  assert.match(text, /M-004[\s\S]*one channel: a duration is sampled at the sweep rate/);
});

test("a DISAGREEING count is printed as published by neither, never as the finer reading", () => {
  const text = block(
    {},
    docs({
      measurements: {
        schemaVersion: 2,
        measurements: [
          measurement({
            countBearing: true,
            scales: [
              { width: 240, count: 5 },
              { width: 1080, count: 4 },
            ],
          }),
        ],
      },
    }),
  );
  assert.match(text, /count: 240px=5, 1080px=4 — DISAGREED, published by neither/);
  assert.ok(!/— agreed/.test(text));
});

test("the tail hands the reader check-plan and both consumer rules", () => {
  const text = block();
  assert.match(text, /check a plan against it: video-read\.mjs check-plan --dir \/read\/clip-01/);
  assert.match(text, /a constant with no\n {6}citation is a DESIGN DECISION/);
  assert.match(text, /Nothing in UNRESOLVED or NOT APPLICABLE is built/);
});

test("the reference-lane advisory prints ONLY on mode=reference stage=done", () => {
  const { root, readRoot } = readDir("lane");
  const state = path.join(root, ".playdreams/var/state");
  mkdirSync(state, { recursive: true });
  const put = (doc) =>
    writeFileSync(path.join(state, "scope-state.json"), JSON.stringify(doc, null, 2));
  const rendered = () => renderHandoff(readRoot, record(), { short: "abc" }, validation(), docs());
  assert.ok(!rendered().includes("NOTE (reference lane)"), "no scope-state, no note");
  put({ mode: "reference", stage: "build" });
  assert.ok(!rendered().includes("NOTE (reference lane)"), "mid-build, no note");
  put({ mode: "reference", stage: "done" });
  const text = rendered();
  assert.match(text, /NOTE \(reference lane\)/);
  assert.match(text, /That hold is about the BUILD, not about this/);
});

// ── the basis binding (D8 step 2) ────────────────────────────────────────────

test("a hand-off with NO validate against the current basis is REFUSED with re-run validate", () => {
  const { readRoot } = readDir("unbound");
  const r = run(["handoff", "--dir", readRoot]);
  assert.equal(r.code, 1);
  assert.match(r.v.detail, /no validate was recorded against basis [0-9a-f]{12}/);
  assert.match(r.v.detail, /re-run `video-read\.mjs validate/);
  assert.match(r.v.detail, /A stale hand-off is REFUSED, not marked/);
  assert.ok(!readdirSync(readRoot).includes("handoffs"), "nothing was written");
});

test("a validate against an OLDER basis does not bind — the records moved under it", () => {
  const { readRoot } = readDir("stale");
  stampValidation(readRoot, "pass");
  // One byte of one record, and the basis is a different basis.
  writeFileSync(
    path.join(readRoot, "measurements.json"),
    JSON.stringify({ schemaVersion: 2, measurements: [] }),
  );
  const r = run(["handoff", "--dir", readRoot]);
  assert.equal(r.code, 1);
  assert.match(r.v.detail, /1 validation\(s\) on record, none of them against it/);
});

test("stamping a validation leaves the basis hash UNTOUCHED — the strip is what breaks the circle", () => {
  const { readRoot } = readDir("strip");
  const before = basisFor(readRoot).hash;
  const stamped = stampValidation(readRoot, "unverifiable");
  assert.equal(stamped.hash, before);
  assert.equal(
    basisFor(readRoot).hash,
    before,
    "validations[] is stripped, so recording one cannot invalidate what it recorded",
  );
  // And every OTHER field of read.json still moves it.
  const rec = loadRecord(readRoot);
  rec.what = "something else";
  saveRecord(readRoot, rec);
  assert.notEqual(basisFor(readRoot).hash, before);
});

// ── D8 step 3: what delivers and what does not ───────────────────────────────

test("a FAIL validate delivers nothing (1), and an ABSENT one keeps its own code (3)", () => {
  for (const [status, code] of [
    ["fail", 1],
    ["absent", 3],
  ]) {
    const { readRoot } = readDir(`refuse-${status}`);
    stampValidation(readRoot, status);
    const r = run(["handoff", "--dir", readRoot]);
    assert.equal(r.code, code, status);
    assert.equal(r.v.status, status);
    assert.ok(!readdirSync(readRoot).includes("handoffs"), `${status} wrote nothing`);
  }
});

test("an UNVERIFIABLE read DELIVERS, marked (2), and the mark travels in the block itself", () => {
  const { readRoot } = readDir("unverifiable");
  stampValidation(readRoot, "unverifiable", { checked: 3, of: 5 });
  const r = run(["handoff", "--dir", readRoot]);
  assert.equal(r.code, 2);
  assert.match(r.v.reason, /delivered and MARKED/);
  assert.match(r.v.reason, /could not decide 2 of its 5 subject\(s\)/);
  assert.match(r.out, /BASIS: [0-9a-f]{12} {3}\(validate: \[\?\] unverifiable {3}checked 3 of 5/);
});

test("a PASS read delivers unmarked (0), stores the block, and records what it stood on", () => {
  const { readRoot } = readDir("pass");
  const b = stampValidation(readRoot, "pass", { checked: 5, of: 5 });
  const r = run(["handoff", "--dir", readRoot]);
  assert.equal(r.code, 0);
  assert.match(r.out, /BASIS: [0-9a-f]{12} {3}\(validate: \[V\] pass/);

  const files = readdirSync(path.join(readRoot, "handoffs"));
  assert.equal(files.length, 1);
  assert.match(files[0], /^\d{8}T\d{6}Z-[0-9a-f]{12}\.txt$/, "no colon reaches a Windows filename");
  assert.ok(files[0].includes(b.short), "the basis it stood on names the file");

  const rec = loadRecord(readRoot);
  assert.equal(rec.handoffs.length, 1);
  assert.equal(rec.handoffs[0].basisHash, b.hash);
  assert.equal(rec.handoffs[0].verdict, "pass");
  assert.deepEqual(Object.keys(rec.handoffs[0].files).sort(), [
    "absence-list.json",
    "extractions.json",
    "layout.json",
    "measurements.json",
    "read.json",
    "spans.json",
  ]);
  // The stored text is the delivered text, byte for byte.
  assert.equal(
    readFileSync(rec.handoffs[0].file, "utf8").trimEnd(),
    r.out.split("\n[video-read] stored:")[0],
  );
});

test("storing a hand-off does not move the basis, so a SECOND hand-off of one basis still emits", () => {
  const { readRoot } = readDir("second");
  const b = stampValidation(readRoot, "pass", { checked: 5, of: 5 });
  assert.equal(run(["handoff", "--dir", readRoot]).code, 0);
  assert.equal(basisFor(readRoot).hash, b.hash, "handoffs[] is stripped from the basis");
  const again = run(["handoff", "--dir", readRoot]);
  assert.equal(again.code, 0, "the binding survived its own append");
  assert.equal(loadRecord(readRoot).handoffs.length, 2);
});

test("a directory with no read.json is ABSENT, not a failure to look", () => {
  const root = makeTempDir("pd-handoff-empty-");
  const r = run(["handoff", "--dir", root]);
  assert.equal(r.code, 3);
  assert.match(r.v.reason, /holds no read\.json/);
});

// ── D8 step 4: drift ─────────────────────────────────────────────────────────

test("--verify passes while the six records stand, and names EXACTLY which one moved", () => {
  const { readRoot } = readDir("verify");
  stampValidation(readRoot, "pass", { checked: 5, of: 5 });
  run(["handoff", "--dir", readRoot]);
  const file = loadRecord(readRoot).handoffs[0].file;

  const ok = run(["handoff", "--verify", file]);
  assert.equal(ok.code, 0);
  assert.equal(ok.v.checked, 6);

  writeFileSync(
    path.join(readRoot, "measurements.json"),
    JSON.stringify({ schemaVersion: 2, measurements: [] }),
  );
  const moved = run(["handoff", "--verify", file]);
  assert.equal(moved.code, 1);
  assert.match(moved.v.detail, /1 of the six records changed/);
  assert.match(moved.v.detail, /measurements\.json: [0-9a-f]{64} -> [0-9a-f]{64}/);
  assert.ok(!moved.v.detail.includes("spans.json:"), "the records that did not move are not named");
  assert.equal(moved.v.checked, 5);
});

test("a hand-off file this read never delivered cannot be verified against it", () => {
  const { readRoot } = readDir("unrecorded");
  const dir = path.join(readRoot, "handoffs");
  mkdirSync(dir, { recursive: true });
  const rogue = path.join(dir, `${utcStamp()}-deadbeefcafe.txt`);
  writeFileSync(rogue, "READ: clip-01\n");
  const r = run(["handoff", "--verify", rogue]);
  assert.equal(r.code, 1);
  assert.match(r.v.detail, /records no hand-off delivered at/);
});

test("driftedRecords names a record the stored set never carried at all", () => {
  // A hand-off stored before a record existed carries no entry for it, and "(not recorded)" is the
  // honest left-hand side — silently treating a missing entry as unchanged is how a record that
  // APPEARED under a delivered block goes unnamed.
  const every = (v) => Object.fromEntries(BASIS_FILES.map((n) => [n, v]));
  assert.deepEqual(driftedRecords(every("aa"), every("aa")), []);
  const stored = { ...every("aa") };
  delete stored["layout.json"];
  assert.deepEqual(driftedRecords(stored, { ...every("aa"), "layout.json": "bb" }), [
    "layout.json: (not recorded) -> bb",
  ]);
});

// ── check-plan (the consumer side) ───────────────────────────────────────────

function plan(readRoot, text) {
  const file = path.join(readRoot, "plan.md");
  writeFileSync(file, text);
  return file;
}

// A minimal valid single-read hand-off block for THIS read (Task 1.6): a `READ: clip-01` header
// (its id equals basename(readRoot), which readDir always makes `clip-01`), a BASIS line, and a
// NEXT: tail. The graded plan body follows a blank line, so it sits OUTSIDE the block (the blank line
// closes the block; the READ/BASIS/NEXT lines land at scoped indices 0..2 and the body at index 4+)
// and is graded normally. `basis: null` omits the BASIS line; a string pins a specific hash.
function handoffBlock(readRoot, { basis = basisFor(readRoot).short, body = "" } = {}) {
  const head = [`READ: clip-01  —  ${readRoot}`];
  if (basis !== null)
    head.push(
      `BASIS: ${basis}   (validate: [+] pass   checked 5 of 5   at 2026-08-20T10:00:00.000Z)`,
    );
  head.push("NEXT: paste this block into /write-plan.");
  return `${head.join("\n")}\n\n${body}`;
}

// Every check-plan plan pastes a valid block for its own read; withBasis prepends that block (which
// carries the read's current BASIS) and keeps the graded body outside it.
const withBasis = (readRoot, body) => handoffBlock(readRoot, { body });

test("a cited M-### that is not a valid id in THIS read's ledger is a fail", () => {
  const { readRoot } = readDir("bad-id");
  const p = plan(readRoot, withBasis(readRoot, "The tray holds 4 slots [M-999].\n"));
  const r = run(["check-plan", "--dir", readRoot, "--plan", p]);
  assert.equal(r.code, 1);
  assert.match(r.v.detail, /the plan cites M-999, which is not a valid measurement id/);
  assert.match(r.v.detail, /1 valid: M-001/);
});

test("a valid citation against the current basis passes", () => {
  const { readRoot } = readDir("good");
  const p = plan(readRoot, withBasis(readRoot, "The tray holds 4 slots [M-001].\n"));
  const r = run(["check-plan", "--dir", readRoot, "--plan", p]);
  assert.equal(r.code, 0, r.v.detail ?? r.v.reason);
  assert.equal(r.v.status, "pass");
});

test("an OPEN gap id beside a number, with no word for having picked it, is a fail", () => {
  const { readRoot } = readDir("gap-cited");
  const p = plan(
    readRoot,
    withBasis(readRoot, "Tray capacity is 7 (tray-capacity-unfilmed).\nSee [M-001].\n"),
  );
  const r = run(["check-plan", "--dir", readRoot, "--plan", p]);
  assert.equal(r.code, 1);
  assert.match(r.v.detail, /line 5 names open gap "tray-capacity-unfilmed" beside a number/);
  assert.match(
    r.v.detail,
    new RegExp(PICKED_MARKERS.join(", ").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
  );
});

test("the same line SAYING it was picked is accepted — the rule is a closed vocabulary, not a tone", () => {
  const { readRoot } = readDir("gap-picked");
  for (const marker of ["picked", "assumed", "design decision", "placeholder"]) {
    const p = plan(
      readRoot,
      withBasis(readRoot, `Tray capacity 7 — ${marker}, cites gap tray-capacity-unfilmed.\n`),
    );
    const r = run(["check-plan", "--dir", readRoot, "--plan", p]);
    assert.equal(r.code, 0, `${marker}: ${r.v.detail ?? r.v.reason}`);
  }
});

test("a NOT-APPLICABLE gap cited as though measured is refused by its own name", () => {
  const { readRoot } = readDir("gap-na", {
    d: docs({
      absence: {
        sweepFps: 30,
        extraction: EXTRACTION,
        gaps: [gap({ id: "no-shop", notApplicable: true, notApplicableBecause: "no shop" })],
      },
    }),
  });
  const p = plan(readRoot, withBasis(readRoot, "The shop sells 3 boosters (no-shop).\n"));
  const r = run(["check-plan", "--dir", readRoot, "--plan", p]);
  assert.equal(r.code, 1);
  assert.match(r.v.detail, /names NOT-APPLICABLE gap "no-shop"/);
});

test("the PASTED hand-off block does not trip the gap rule it is required to contain", () => {
  // The UNRESOLVED block prints every open gap id, with its question and usually a number in it.
  // Grading the paste would refuse every plan that followed the instruction to paste the block.
  const { readRoot } = readDir("pasted");
  stampValidation(readRoot, "pass", { checked: 5, of: 5 });
  run(["handoff", "--dir", readRoot]);
  const text = readFileSync(loadRecord(readRoot).handoffs[0].file, "utf8");
  const p = plan(readRoot, `${text}\nBuild the tray with 4 slots [M-001].\n`);
  const r = run(["check-plan", "--dir", readRoot, "--plan", p]);
  assert.equal(r.code, 0, r.v.detail ?? r.v.reason);
  assert.ok(text.includes("tray-capacity-unfilmed"), "the block really does name the open gap");
});

test("a plan with no BASIS line names no version of this read", () => {
  const { readRoot } = readDir("no-basis");
  // The block is present (so it is not "declares no dependency"), but carries NO BASIS line.
  const p = plan(
    readRoot,
    handoffBlock(readRoot, { basis: null, body: "The tray holds 4 slots [M-001].\n" }),
  );
  const r = run(["check-plan", "--dir", readRoot, "--plan", p]);
  assert.equal(r.code, 2);
  assert.match(r.v.reason, /carries no "BASIS: <hash>" line/);
});

test("a DRIFTED basis is unverifiable and names the record that moved, never a fail", () => {
  const { readRoot } = readDir("drift");
  stampValidation(readRoot, "pass", { checked: 5, of: 5 });
  run(["handoff", "--dir", readRoot]);
  const old = basisFor(readRoot).short;
  writeFileSync(path.join(readRoot, "layout.json"), JSON.stringify({ ok: true, screens: [{}] }));
  const p = plan(
    readRoot,
    handoffBlock(readRoot, { basis: old, body: "The tray holds 4 slots [M-001].\n" }),
  );
  const r = run(["check-plan", "--dir", readRoot, "--plan", p]);
  // The plan may have been perfectly true when it was written; what changed is the read.
  assert.equal(r.code, 2);
  assert.match(r.v.reason, /layout\.json: [0-9a-f]{64} -> [0-9a-f]{64}/);
});

test("a basis this read never delivered says so rather than guessing at the drift", () => {
  const { readRoot } = readDir("unknown-basis");
  const p = plan(
    readRoot,
    handoffBlock(readRoot, { basis: "0123456789ab", body: "See [M-001].\n" }),
  );
  const r = run(["check-plan", "--dir", readRoot, "--plan", p]);
  assert.equal(r.code, 2);
  assert.match(r.v.reason, /no hand-off of that basis was ever delivered from this read/);
});

test("uncited numeric literals are COUNTED and never refused", () => {
  const { readRoot } = readDir("literals");
  const p = plan(
    readRoot,
    withBasis(
      readRoot,
      "The tray holds 4 slots [M-001].\nThe board is 9 wide.\nSpacing is 12.5.\n",
    ),
  );
  const r = run(["check-plan", "--dir", readRoot, "--plan", p]);
  assert.equal(r.code, 0, "a count is a prompt to look, not a verdict");
  assert.equal(r.report.own, 2);
  assert.deepEqual(r.report.lines, [6, 7]);
  assert.match(
    r.out,
    /2 line\(s\) outside the pasted hand-off carry a numeric literal and no M-###/,
  );
  assert.match(r.out, /a constant with no citation is a DESIGN DECISION/);
});

test("a plan that cites NOTHING is unverifiable — it has not been checked against this read at all", () => {
  const { readRoot } = readDir("cites-nothing");
  const p = plan(readRoot, withBasis(readRoot, "Build the tray.\n"));
  const r = run(["check-plan", "--dir", readRoot, "--plan", p]);
  assert.equal(r.code, 2);
  assert.match(r.v.reason, /cites no M-### and names no gap/);
});

test("a declared plan file that is not there is ABSENT (3), not a fail", () => {
  const { readRoot } = readDir("no-plan");
  const r = run(["check-plan", "--dir", readRoot, "--plan", path.join(readRoot, "nope.md")]);
  assert.equal(r.code, 3);
  assert.match(r.v.reason, /the plan the invocation DECLARED is not there/);
});

// ── the CLI surface ──────────────────────────────────────────────────────────

test("both subcommands refuse an unknown VALUE flag rather than ignoring it", () => {
  // The `footage-clips.mjs` incident `video-read-argv.mjs`'s header names: three unknown flags
  // accepted, all three ignored, exit 0. One table, one parser, one refusal.
  const { readRoot } = readDir("flags");
  for (const argv of [
    ["handoff", "--dir", readRoot, "--select", "a"],
    ["check-plan", "--dir", readRoot, "--plan", "x", "--registry", "y"],
  ]) {
    const r = run(argv);
    assert.equal(r.code, 1, argv.join(" "));
    assert.match(r.v.detail, /unknown flag/);
  }
});

test("neither subcommand takes ANOTHER subcommand's boolean — the hole S6 reported, closed", () => {
  // `BOOLEANS` used to be one global set, so a boolean was legal everywhere and ignored everywhere:
  // `handoff --force` and `check-plan --all` parsed, stored a `true` nobody reads, and exited on
  // the verdict of a run that did none of what the flag asked. Same incident as the value flags
  // above, reached from the other side of the same table.
  const { readRoot } = readDir("borrowed-booleans");
  for (const [argv, flag] of [
    [["handoff", "--dir", readRoot, "--force"], "--force"],
    [["handoff", "--dir", readRoot, "--write"], "--write"],
    [["check-plan", "--dir", readRoot, "--plan", "x", "--all"], "--all"],
    [["check-plan", "--dir", readRoot, "--plan", "x", "--work"], "--work"],
  ]) {
    const r = run(argv);
    assert.equal(r.code, 1, argv.join(" "));
    assert.match(r.v.detail, new RegExp(`unknown flag ${flag} `), argv.join(" "));
  }
});

test("check-plan REQUIRES both --dir and --plan", () => {
  const { readRoot } = readDir("required");
  assert.match(run(["check-plan", "--dir", readRoot]).v.detail, /--plan is REQUIRED/);
  assert.match(run(["check-plan", "--plan", "x"]).v.detail, /--dir is REQUIRED/);
});

test("init -> validate -> handoff binds end to end through the real CLI", () => {
  // The one test that goes through `validateRead` rather than a stamped fixture. A read in a temp
  // directory can never reach a whole-read `pass` — `isVolatileRoot` grades any path under
  // `os.tmpdir()` volatile — so `unverifiable` IS the honest end state here, and it delivers.
  const root = makeTempDir("pd-handoff-cli-");
  const video = path.join(root, "gameplay.mp4");
  writeFileSync(video, "clip bytes");
  const readRoot = path.join(root, ".playdreams/var/video-reads/gameplay");
  assert.equal(
    run([
      "init",
      "--root",
      root,
      "--video",
      video,
      "--fps",
      "30",
      "--width",
      "native",
      "--spans",
      "0:10",
    ]).code,
    0,
  );
  assert.equal(run(["handoff", "--dir", readRoot]).code, 1, "no validate yet");
  assert.equal(run(["validate", "--dir", readRoot]).code, 2);
  const r = run(["handoff", "--dir", readRoot]);
  assert.equal(r.code, 2);
  assert.match(r.out, /READ: gameplay/);
  assert.match(r.out, /GRID\/sweep: {2}NONE — no sweep has run/);
  assert.match(r.out, /UNRESOLVED — the shot list/);
  assert.equal(run(["handoff", "--verify", loadRecord(readRoot).handoffs[0].file]).code, 0);
});
