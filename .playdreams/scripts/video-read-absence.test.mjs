// THE S5 SUITE: the absence list as a deliverable — where its mechanical rows come from, that they
// reach it, and the blocks the hand-off will render them into.
//
// EVERY CHECK IS SHOWN FIRING ON THE BAD SHAPE AND PASSING ON THE REPAIRED ONE.
//
// NO ffmpeg, NO video, NO PNG, NO network. `init` needs a file to hash, so the suite writes a few
// bytes and calls them a clip; every other input here is a fixture object.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { makeTempDir } from "./lib/test-tmp.mjs";
import { absenceRateProblems, absenceVerdict } from "./reference-absence.mjs";
import { LIMIT_KINDS } from "./reference-vocabulary.mjs";
import { main } from "./video-read.mjs";
import {
  absenceBlocks,
  owedGaps,
  ratePhrase,
  remainderGap,
  screenGap,
  slug,
} from "./video-read-absence.mjs";
import { absencePart, mechanicalProblems } from "./video-read-absence-verdict.mjs";
import { countScaleGap } from "./video-read-layout-verdict.mjs";
import { idProblems } from "./video-read-primitives.mjs";
import { screenIdentityPart } from "./video-read-screen-verdict.mjs";
import { spanSetGap } from "./video-read-steps-verdict.mjs";

const tmp = (tag) => makeTempDir(`pd-video-read-abs-${tag}-`);
const rec = (over = {}) => ({
  grids: { sweep: { extraction: "sweep-01", fpsExtraction: 30 }, layout: null, layoutNative: null },
  ...over,
});
const scaleMeas = (a, b) => ({
  id: "M-001",
  what: "tray slots",
  kind: "count",
  countBearing: true,
  scales: [
    { width: 240, count: a },
    { width: 1080, count: b },
  ],
});

// ── the identifier shape ─────────────────────────────────────────────────────

test("a generated gap id is kebab, capped and never empty — a layout screen id is not bound by that regex", () => {
  assert.equal(slug("Gameplay Screen 2"), "gameplay-screen-2");
  assert.equal(slug("__///__"), "unnamed");
  assert.equal(slug(null), "unnamed");
  const long = slug("x".repeat(200));
  assert.equal(long.length, 64);
  assert.deepEqual(idProblems(slug("HUD / Top-Bar!"), "id"), []);
});

// ── the two new producers (D9's third and fourth mechanical sources) ─────────

test("a screen-identity refusal splits into TWO limit kinds, and the split is the deliverable", () => {
  // never framed -> `coverage`: new footage closes it and nothing else does.
  const never = screenGap(
    { kind: "never-framed", screenId: "shop", where: "measurements[M-002]" },
    rec(),
  );
  assert.equal(never.limitKind, "coverage");
  assert.equal(never.id, "screen-unframed-shop");
  assert.match(never.remedy, /Supply footage that frames "shop"/);
  // framed but not in the declared state -> `unfilmed`: the screen exists, this recording lacked it.
  const state = screenGap(
    {
      kind: "wrong-state",
      screenId: "gameplay",
      where: "measurements[M-003]",
      reason: "census[0] declares 5, frame shows 3",
    },
    rec(),
  );
  assert.equal(state.limitKind, "unfilmed");
  assert.equal(state.id, "screen-state-unfilmed-gameplay");
  assert.match(state.question, /census\[0\] declares 5/);
  for (const g of [never, state]) {
    assert.ok(LIMIT_KINDS.includes(g.limitKind));
    assert.equal(g.disposition, "open");
    assert.equal(
      g.subjectKind,
      undefined,
      "a screen is not a MEASUREMENT_KIND — claiming one would fire rule 3's heuristic for no reason",
    );
  }
});

test("a remainderOnly structure claim becomes an `unfilmed` gap, and carries NO subjectKind", () => {
  const g = remainderGap({ id: "M-007", what: "board tile count", kind: "structure" }, rec());
  assert.equal(g.limitKind, "unfilmed");
  assert.equal(g.id, "remainder-only-m-007");
  assert.match(g.question, /AUTHORED size of "board tile count"/);
  assert.match(g.remedy, /startAnchored:true/);
  // The record it names is the very measurement that is ALLOWED to stand, and its `what` is quoted
  // in the question — a `subjectKind: "structure"` would report a self-referential finding on every
  // honest remainder claim.
  assert.equal(g.subjectKind, undefined);
});

test("every generated question carries its rate — an absence claim with no rate on it means nothing", () => {
  assert.equal(ratePhrase(rec()), "at 30fps over sweep-01");
  assert.equal(
    ratePhrase({}),
    "at the sweep rate",
    "no sweep yet still yields a phrase the lint accepts",
  );
  for (const r of [rec(), {}])
    for (const g of [
      screenGap({ kind: "never-framed", screenId: "shop", where: "m" }, r),
      screenGap({ kind: "wrong-state", screenId: "shop", where: "m", reason: "x" }, r),
      remainderGap({ id: "M-001", what: "tiles", kind: "structure" }, r),
    ])
      assert.deepEqual(absenceRateProblems(`${g.question} ${g.remedy}`, "gap"), []);
});

// ── the four sources, landed ────────────────────────────────────────────────

test("owedGaps lands all FOUR mechanical sources, and the two prior stages' rows VERBATIM", () => {
  const decision = {
    regimes: ["static", "scrolling"],
    refusal: "mixed-or-ambiguous",
    reason: "two regimes",
  };
  const spanGap = spanSetGap(decision, 3);
  const r = rec({ spanSet: { gap: spanGap } });
  const disagree = scaleMeas(4, 5);
  const owed = owedGaps({
    rec: r,
    measDoc: {
      measurements: [
        disagree,
        { id: "M-002", what: "tiles", kind: "structure", remainderOnly: true },
      ],
    },
    screenRefusals: [{ kind: "never-framed", screenId: "shop", where: "measurements[M-003]" }],
  });
  assert.equal(owed.length, 4);
  assert.deepEqual(
    owed.map((g) => `${g.limitKind}:${g.source}`),
    [
      "coverage:footage-refusals.spanSetDecision",
      "resolution:video-read.countBearing",
      "unfilmed:video-read.remainderOnly",
      "coverage:video-read.screenIdentity",
    ],
  );
  // S3's and S4's rows are carried across UNCHANGED — not rebuilt here from a remembered refusal.
  assert.deepEqual(owed[0], spanGap);
  assert.deepEqual(owed[1], countScaleGap(disagree, disagree.scales));
});

test("two scales that AGREE owe nothing, and two measurements on one unframed screen are ONE gap", () => {
  assert.deepEqual(owedGaps({ rec: rec(), measDoc: { measurements: [scaleMeas(4, 4)] } }), []);
  const dup = owedGaps({
    rec: rec(),
    measDoc: null,
    screenRefusals: [
      { kind: "never-framed", screenId: "shop", where: "measurements[M-001]" },
      { kind: "never-framed", screenId: "shop", where: "measurements[M-002]" },
    ],
  });
  assert.equal(dup.length, 1);
});

test("a single-scale load-bearing count owes no gap — one reading is unverifiable, not a resolution limit", () => {
  const one = { ...scaleMeas(4, 4), scales: [{ width: 240, count: 4 }] };
  assert.deepEqual(owedGaps({ rec: rec(), measDoc: { measurements: [one] } }), []);
});

test("every generated row survives absenceVerdict inside a well-formed list", () => {
  const owed = owedGaps({
    rec: rec({
      spanSet: { gap: spanSetGap({ regimes: ["a", "b"], refusal: "r", reason: "why" }, 2) },
    }),
    measDoc: {
      measurements: [
        scaleMeas(4, 5),
        { id: "M-002", what: "tiles", kind: "structure", remainderOnly: true },
      ],
    },
    screenRefusals: [{ kind: "wrong-state", screenId: "gameplay", where: "m", reason: "x" }],
  });
  const v = absenceVerdict(list(owed));
  assert.deepEqual(v.problems, []);
  assert.equal(
    v.mayClaimComplete,
    false,
    "every mechanical row is open, so nothing may claim completeness",
  );
  assert.equal(v.counts.byLimitKind.coverage, 1); // the span-set refusal
  assert.equal(v.counts.byLimitKind.resolution, 1); // the scale disagreement
  assert.equal(v.counts.byLimitKind.unfilmed, 2); // the remainder claim and the unfilmed screen state
  assert.equal(
    v.counts.byLimitKind.observability,
    0,
    "nothing mechanical is observability-limited — there is no shot to ask for, and the tool must never put one in the shot list",
  );
  // …and the same rows with the remedy stripped are refused, so the check is seen refusing.
  const stripped = list(owed.map((g) => ({ ...g, remedy: undefined })));
  assert.equal(absenceVerdict(stripped).problems.filter((p) => /no remedy/.test(p)).length, 4);
});

// ── the mechanical-row check ────────────────────────────────────────────────

test("a list that OMITS a row this read's own refusals produced is a problem, and naming it is the fix", () => {
  const owed = owedGaps({ rec: rec(), measDoc: { measurements: [scaleMeas(4, 5)] } });
  const p = mechanicalProblems(owed, list([]), rec());
  assert.equal(p.length, 1);
  assert.match(p[0], /omits 1 row\(s\) this read's own refusals produced/);
  assert.match(p[0], /count-at-resolution-limit-m-001 \[resolution, video-read\.countBearing\]/);
  assert.match(p[0], /absence --dir <read-dir> --write/);
  assert.deepEqual(mechanicalProblems(owed, list(owed), rec()), []);
});

test("a list stating a rate or an extraction this read did not sweep at is a problem", () => {
  const fast = { ...list([]), sweepFps: 60 };
  assert.match(
    mechanicalProblems([], fast, rec())[0],
    /records sweepFps 60 and this read swept at 30/,
  );
  const other = { ...list([]), extraction: "sweep-99" };
  assert.match(
    mechanicalProblems([], other, rec())[0],
    /two frame sets with the same f_#### naming/,
  );
  // With no sweep on the record there is nothing to disagree with, and inventing one would refuse
  // every list authored before the sweep ran.
  assert.deepEqual(mechanicalProblems([], fast, {}), []);
});

// ── the verdict part ────────────────────────────────────────────────────────

test("a MISSING list is unverifiable and NAMES the owed rows; a PRESENT one that omits them is a FAIL", () => {
  const root = tmp("part");
  const file = path.join(root, "absence-list.json");
  const owed = owedGaps({ rec: rec(), measDoc: { measurements: [scaleMeas(4, 5)] } });
  // Missing: the honest third state. Running the derivation must NEVER turn it into a failure.
  const gone = absencePart(file, null, { owed, rec: rec() });
  assert.equal(gone.parts.length, 1);
  assert.equal(gone.parts[0].status, "unverifiable");
  assert.match(gone.parts[0].reason, /already owe it 1 row\(s\): count-at-resolution-limit-m-001/);
  // Present and omitting it: a document reading as a complete statement that is not one.
  writeFileSync(file, JSON.stringify(list([])));
  const short = absencePart(file, null, { owed, rec: rec() });
  assert.equal(short.parts[0].status, "fail");
  assert.match(short.parts[0].detail, /omits 1 row/);
  // Present and carrying it: back to one `unverifiable` per open gap (D4), never a pass.
  writeFileSync(file, JSON.stringify(list(owed)));
  const landed = absencePart(file, null, { owed, rec: rec() });
  assert.equal(landed.parts.length, 1);
  assert.equal(landed.parts[0].status, "unverifiable");
  assert.match(landed.parts[0].reason, /\[resolution\] is open \(open\)/);
  assert.match(landed.printed[0], /productionMayStart=/);
});

// ── the hand-off blocks (D8's data, rendered in S6) ─────────────────────────

test("absenceBlocks carries every OPEN gap by id, every NOT-APPLICABLE row with its reason, and the rate line", () => {
  const open = {
    id: "tray-capacity",
    question: "capacity?",
    limitKind: "coverage",
    remedy: "film it",
    disposition: "requested",
  };
  const na = {
    id: "wall-jump",
    question: "wall jump?",
    limitKind: "coverage",
    remedy: "n/a",
    disposition: "supplied",
    notApplicable: true,
    notApplicableBecause: "this game has no wall jump",
  };
  const done = {
    id: "combo-window",
    question: "window?",
    limitKind: "coverage",
    remedy: "filmed",
    disposition: "supplied",
  };
  const b = absenceBlocks(list([open, na, done]), rec());
  assert.deepEqual(
    b.unresolved.map((g) => g.id),
    ["tray-capacity"],
  );
  assert.equal(
    b.unresolved[0].disposition,
    "requested",
    "asking is not answering — `requested` is still open",
  );
  assert.deepEqual(b.notApplicable, [
    { id: "wall-jump", question: "wall jump?", because: "this game has no wall jump" },
  ]);
  assert.equal(
    b.absentAt.line,
    'ABSENT AT: 30fps over sweep-01. Every "not there" above means "not there at this rate".',
  );
});

test("absenceBlocks falls back to the read's own sweep grid, and says so when neither has one", () => {
  const bare = { ...list([]), sweepFps: null, extraction: null };
  assert.equal(absenceBlocks(bare, rec()).absentAt.sweepFps, 30);
  assert.match(absenceBlocks(bare, {}).absentAt.line, /\(unrecorded\)/);
  assert.deepEqual(absenceBlocks(null, {}).unresolved, []);
});

// ── the screen refusals are COLLECTED as they are graded ────────────────────

test("screenIdentityPart collects the two FOOTAGE limits and never the authoring omission", () => {
  const layout = {
    screens: [{ id: "gameplay", components: [{ id: "hud", box: { x: 0, y: 0, w: 1, h: 1 } }] }],
  };
  const r = { grids: { layout: { analysisSize: { w: 100, h: 100 } } } };
  // (a) a number with no screen declared at all — nobody's footage closes that.
  const none = [];
  screenIdentityPart({ measurements: [{ id: "M-001", what: "x" }] }, r, layout, { collect: none });
  assert.deepEqual(none, []);
  // (b) a screen that is not in this read's layout — the camera never framed it.
  const framed = [];
  const v = screenIdentityPart(
    {
      measurements: [
        { id: "M-002", what: "x", screenDecl: { screenId: "shop", census: [], readouts: [] } },
      ],
    },
    r,
    layout,
    { collect: framed },
  );
  assert.equal(v.status, "fail");
  assert.deepEqual(framed, [
    { kind: "never-framed", screenId: "shop", where: "measurements[M-002]" },
  ]);
});

// ── the subcommand ──────────────────────────────────────────────────────────

test("`absence` reports what the list is missing, lands it on --write, and is idempotent", () => {
  const p = project("cli");
  run(initArgs(p));
  seedSpanSetRefusal(p.readDir);
  const file = path.join(p.readDir, "absence-list.json");

  // No list: reported, never seeded — the absence list is authored.
  const bare = run(["absence", "--dir", p.readDir]);
  assert.equal(bare.code, 0);
  assert.match(bare.out, /1 mechanical gap row\(s\) derived/);
  assert.match(bare.out, /no absence-list\.json yet/);
  assert.equal(existsSync(file), false);
  const refused = run(["absence", "--dir", p.readDir, "--write"]);
  assert.equal(refused.code, 1);
  assert.match(refused.v.detail, /absence list is AUTHORED, not seeded/);

  // Authored and incomplete: a refusal with the id in it.
  writeFileSync(file, JSON.stringify(list([]), null, 2));
  const missing = run(["absence", "--dir", p.readDir]);
  assert.equal(missing.code, 1);
  assert.match(missing.v.detail, /omits mixed-or-ambiguous-footage-requires-user-validated-spans/);

  // --write lands it, leaves everything else alone, and a second run adds nothing.
  assert.equal(run(["absence", "--dir", p.readDir, "--write"]).code, 0);
  const doc = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(doc.gaps.length, 1);
  assert.equal(doc.gaps[0].limitKind, "coverage");
  assert.equal(doc.screens.length, 1, "the authored rows are untouched");
  run(["absence", "--dir", p.readDir, "--write"]);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).gaps.length, 1);
  assert.equal(run(["absence", "--dir", p.readDir]).code, 0);
});

test("`absence --write` never overwrites an author's decision about a row it once landed", () => {
  const p = project("keep");
  run(initArgs(p));
  seedSpanSetRefusal(p.readDir);
  const file = path.join(p.readDir, "absence-list.json");
  writeFileSync(file, JSON.stringify(list([]), null, 2));
  run(["absence", "--dir", p.readDir, "--write"]);
  const doc = JSON.parse(readFileSync(file, "utf8"));
  doc.gaps[0].disposition = "supplied";
  doc.gaps[0].question = "rewritten by the author";
  writeFileSync(file, JSON.stringify(doc, null, 2));
  run(["absence", "--dir", p.readDir, "--write"]);
  const after = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(after.gaps.length, 1);
  assert.equal(after.gaps[0].disposition, "supplied");
  assert.equal(after.gaps[0].question, "rewritten by the author");
});

test("`absence --write` fills the rate fields from the read, and never a wrong one", () => {
  const p = project("rate");
  run(initArgs(p));
  seedSpanSetRefusal(p.readDir, true);
  const file = path.join(p.readDir, "absence-list.json");
  writeFileSync(file, JSON.stringify({ ...list([]), sweepFps: null, extraction: null }, null, 2));
  const r = run(["absence", "--dir", p.readDir, "--write"]);
  assert.match(r.out, /filled sweepFps=30, extraction=sweep-01/);
  const doc = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(doc.sweepFps, 30);
  assert.equal(doc.extraction, "sweep-01");
});

test("`absence` on a directory with no read.json is ABSENT, not a crash", () => {
  const p = project("norec");
  const r = run(["absence", "--dir", path.join(p.root, "nothing-here")]);
  assert.equal(r.code, 3);
  assert.match(r.v.reason, /holds no read\.json/);
});

// ── end to end through validate ─────────────────────────────────────────────

test("a refused span set makes the read's own list owe a row, and the read FAILS until it lands", () => {
  const p = project("e2e");
  run(initArgs(p));
  seedSpanSetRefusal(p.readDir);
  const file = path.join(p.readDir, "absence-list.json");

  // No list yet: unverifiable, and the reason NAMES the row that is owed.
  const none = run(["validate", "--dir", p.readDir]);
  assert.equal(none.v.status, "unverifiable");
  assert.match(none.v.reason, /already owe it 1 row\(s\): mixed-or-ambiguous-footage/);

  // A list that leaves it out: a fail. The document reads as complete and is not.
  writeFileSync(file, JSON.stringify(list([]), null, 2));
  const short = run(["validate", "--dir", p.readDir]);
  assert.equal(short.v.status, "fail");
  assert.equal(short.code, 1);
  assert.match(short.v.detail, /a shot list missing the shot the tool already refused for/);

  // Landed: back to `unverifiable` — one open gap, which is D4's rule and not a failure.
  run(["absence", "--dir", p.readDir, "--write"]);
  const landed = run(["validate", "--dir", p.readDir]);
  assert.equal(landed.v.status, "unverifiable");
  assert.equal(landed.code, 2);
  assert.match(landed.v.reason, /mixed-or-ambiguous-footage-requires-user-validated-spans/);
  assert.match(landed.out, /productionMayStart=false/);
});

// ── fixtures ────────────────────────────────────────────────────────────────

/** A well-formed absence list around `gaps` — screens, families and the rate fields absenceVerdict
 *  requires, so a test of the GAP rules is never passing on the enumeration refusals instead. */
function list(gaps) {
  const citation = { clip: "gameplay", frame: 1, extraction: "sweep-01", fps: 30 };
  return {
    schemaVersion: 1,
    sweepFps: 30,
    extraction: "sweep-01",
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
  };
}

/**
 * The S3 refusal, written onto an initialized read exactly as `consultSpanSet` records it.
 *
 * `withSweep` is OFF by default and that is not incidental: recording a sweep grid whose extraction
 * is in no registry is a `witnessPart` FAIL, which would mask every absence-list grade this suite is
 * about. The rate-field test turns it on because that is the one thing it measures.
 */
function seedSpanSetRefusal(readDir, withSweep = false) {
  const file = path.join(readDir, "read.json");
  const doc = JSON.parse(readFileSync(file, "utf8"));
  if (withSweep) doc.grids.sweep = { extraction: "sweep-01", fpsExtraction: 30 };
  doc.spanSet = {
    classified: true,
    ok: false,
    refusal: "mixed-or-ambiguous",
    reason: "two regimes over 3 span(s)",
    gap: spanSetGap(
      { regimes: ["static", "scrolling"], refusal: "mixed-or-ambiguous", reason: "two regimes" },
      3,
    ),
  };
  writeFileSync(file, JSON.stringify(doc, null, 2));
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
