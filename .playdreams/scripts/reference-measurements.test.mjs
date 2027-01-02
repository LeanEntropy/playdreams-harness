import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  BOUND_KINDS,
  citationProblems,
  completenessRatioProblems,
  ENFORCING_SCHEMA,
  ENUMERATING_KINDS,
  EXIT,
  evidenceFrames,
  ID_RE,
  INSTRUMENT_FIELDS,
  INSTRUMENT_UNBOUNDED,
  instrumentProblems,
  KINDS,
  loadMeasurements,
  measurementsVerdict,
  RETRACTION_STATUSES,
  RETROACTIVE_RULES,
  RULE_REACH,
  reachLine,
  recordProblems,
  referencedIds,
  ruleState,
  SCHEMA_VERSION,
  TEMPLATE,
  TEMPORAL_KINDS,
  temporalProblems,
  unknownIds,
  validIds,
} from "./reference-measurements.mjs";
import { REACH_MARKER } from "./reference-vocabulary.mjs";

const SCRIPT = fileURLToPath(new URL("./reference-measurements.mjs", import.meta.url));

const cite = { clip: "clip1", frame: 2661, extraction: "clip1-native-30fps", fps: 30 };
// An honestly UNBOUNDED instrument: counting slots in a region has no ceiling the region imposes,
// and saying so in one line is the whole cost of the declaration for a record that owes one.
const TRAY = {
  of: "visual enumeration of slots across the tray region",
  maximum: "unbounded",
  why: "no ceiling: the tray region could have shown more slots than it did",
};
const base = (over = {}) => ({
  id: "M-001",
  what: "tray slot count",
  value: 4,
  kind: "count",
  citation: cite,
  evidenceImage: "evidence/M-001.png",
  ...over,
});
const joined = (v) => v.problems.join("\n");

// THE FROZEN BAD RECORD: each entry is one of the four failures that actually happened.
const BAD = {
  schemaVersion: 1,
  measurements: [
    // the f_0040 disagreement — a citation that reads correct and names two images
    base({ id: "M-001", citation: { clip: "clip1", frame: 40 } }),
    // a layout constant with no aspect — the reflow-vs-game-change confusion
    base({ id: "M-002", kind: "layout", what: "HUD band top" }),
    // a level's tile count from a mid-play frame
    base({ id: "M-003", kind: "structure", what: "level 1 tile count", value: 20 }),
    // a frame chosen by a selector with no validity gate — the transition fade
    base({ id: "M-004", selector: "emptiest board", evidenceImage: "e.png" }),
    // a headline number nobody looked at
    base({ id: "M-005", evidenceImage: null }),
  ],
};

test("the frozen bad record FAILS, one problem per real failure", () => {
  const v = measurementsVerdict(BAD);
  assert.equal(v.ok, false);
  const p = joined(v);
  assert.match(p, /M-001.*missing "extraction"/s);
  assert.match(p, /M-002.*must record the ASPECT/s);
  assert.match(p, /M-003.*measures what REMAINED/s);
  assert.match(p, /M-004.*must record selectorValidity/s);
  assert.match(p, /M-005.*no evidenceImage/s);
});

test("the fixed record PASSES", () => {
  const good = {
    schemaVersion: 1,
    measurements: [
      base(),
      base({ id: "M-002", kind: "layout", aspect: "20:9", resolution: "1080x2400" }),
      base({ id: "M-003", kind: "structure", startAnchored: true, progressReadout: "Matches 0" }),
      base({
        id: "M-004",
        selector: "emptiest board",
        selectorValidity: "HUD band lit at normal brightness; no full-screen overlay",
      }),
    ],
  };
  const v = measurementsVerdict(good);
  assert.deepEqual(v.problems, []);
  assert.equal(v.counts.total, 4);
  assert.equal(v.counts.layout, 1);
  assert.equal(v.counts.structure, 1);
});

test("a structure claim may be stamped remainderOnly instead of anchored", () => {
  const v = measurementsVerdict({
    measurements: [base({ kind: "structure", remainderOnly: true })],
  });
  assert.deepEqual(v.problems, []);
});

test("startAnchored must cite the readout it read", () => {
  const v = measurementsVerdict({
    measurements: [base({ kind: "structure", startAnchored: true })],
  });
  assert.match(joined(v), /must cite the progress readout/);
});

// ── THE 2x-WRONG DURATION ────────────────────────────────────────────────────────────────────
// The calibration case, verbatim in shape: a detector timed a TRAY region's luminance transit
// (0.27s) while the claim named the TILE FLIGHT (0.56s). Precise, repeatable, tight distribution,
// medium confidence — and every automated tolerance check passed it, because nothing bound the
// number to the pixels it came out of. No tolerance can detect a reference error.
const timing = (over = {}) =>
  base({
    id: "M-020",
    kind: "timing",
    what: "tile flight duration",
    value: 0.27,
    sourceRegion: { x: 0, y: 1600, w: 720, h: 200, of: "tile flight path, board to tray" },
    eventEdges: { start: "tile leaves its board cell", end: "tile settles in the tray slot" },
    ...over,
  });

test("a timing claim measured in a region that names nothing in the claim is REFUSED", () => {
  const v = measurementsVerdict({
    measurements: [timing({ sourceRegion: { x: 0, y: 1600, w: 720, h: 200, of: "tray slot" } })],
  });
  assert.equal(v.ok, false);
  assert.match(joined(v), /names nothing in common with the claim/);
});

test("a correctly-anchored timing claim passes", () => {
  assert.deepEqual(measurementsVerdict({ measurements: [timing()] }).problems, []);
});

test("a timing claim with no region and no edges is untestable, not passing", () => {
  const v = measurementsVerdict({
    measurements: [timing({ sourceRegion: undefined, eventEdges: undefined })],
  });
  assert.match(joined(v), /must declare the sourceRegion/);
  assert.match(joined(v), /must declare eventEdges/);
});

test("eventEdges must name BOTH edges — a half-declared interval is not an interval", () => {
  for (const edges of [{ start: "a" }, { end: "b" }, { start: "", end: "b" }, {}])
    assert.match(
      joined(measurementsVerdict({ measurements: [timing({ eventEdges: edges })] })),
      /must declare eventEdges/,
    );
});

test("an unlabelled rectangle is refused on ANY kind — it cannot be checked against anything", () => {
  const v = measurementsVerdict({
    measurements: [base({ sourceRegion: { x: 1, y: 2, w: 3, h: 4 } })],
  });
  assert.match(joined(v), /sourceRegion must name what is IN it/);
});

// The escape hatch, and why it is a DECLARATION rather than a looser rule: lexical overlap is a
// weak proxy, so a genuine divergence must be attributable rather than invisible.
test("a divergent region passes only when regionSubjectNote says why", () => {
  const v = measurementsVerdict({
    measurements: [
      timing({
        sourceRegion: { x: 0, y: 0, w: 10, h: 10, of: "tray slot" },
        regionSubjectNote:
          "the tray slot lights on tile arrival; the flight's end edge is only observable there",
      }),
    ],
  });
  assert.deepEqual(v.problems, []);
});

// C3 — the enumeration first.
test("an EMPTY or absent record fails rather than validating nothing", () => {
  assert.match(joined(measurementsVerdict({ measurements: [] })), /measurements\[\] is empty/);
  for (const bad of [null, undefined, 7]) assert.equal(measurementsVerdict(bad).ok, false);
});

test("duplicate ids are refused — an id must name one measurement", () => {
  const v = measurementsVerdict({ measurements: [base(), base()] });
  assert.match(joined(v), /duplicate measurement id M-001/);
});

test("id shape and kind are both constrained", () => {
  assert.ok(ID_RE.test("M-014"));
  assert.ok(!ID_RE.test("M-1"));
  assert.match(
    recordProblems({ ...base(), id: "measurement-1" }, 0).join(""),
    /id must match M-000/,
  );
  assert.ok(KINDS.length > 1);
  const said = recordProblems({ ...base(), kind: "vibes" }, 0).join("");
  assert.ok(said.includes(KINDS.join(" | ")), `names every kind: ${said}`);
});

test("the citation contract demands all four parts", () => {
  assert.deepEqual(citationProblems(cite, "w"), []);
  for (const k of ["clip", "frame", "extraction", "fps"]) {
    const c = { ...cite };
    delete c[k];
    assert.match(citationProblems(c, "w").join(""), new RegExp(`missing "${k}"`));
  }
});

test("referencedIds and unknownIds read ids out of prose", () => {
  assert.deepEqual(referencedIds("the tray holds 4 [observed M-001] per M-001 and M-014"), [
    "M-001",
    "M-014",
  ]);
  assert.deepEqual(unknownIds("cites M-001 and M-999", ["M-001"]), ["M-999"]);
  assert.deepEqual(referencedIds(null), []);
});

// A malformed record must not lend its ids to anything.
test("validIds returns nothing for a record that does not validate", () => {
  const dir = makeTempDir("meas-");
  const bad = join(dir, "bad.json");
  writeFileSync(bad, JSON.stringify(BAD));
  assert.deepEqual(validIds(bad), [], "a malformed record backs no claim");
  const good = join(dir, "good.json");
  writeFileSync(good, JSON.stringify({ measurements: [base()] }));
  assert.deepEqual(validIds(good), ["M-001"]);
  assert.deepEqual(validIds(join(dir, "nope.json")), []);
});

test("the template is deliberately INVALID until filled", () => {
  assert.equal(measurementsVerdict(TEMPLATE).ok, false);
});

test("the template ships at the ENFORCING schema — a fresh project is enforced from record one", () => {
  assert.equal(SCHEMA_VERSION, 2);
  assert.equal(TEMPLATE.schemaVersion, ENFORCING_SCHEMA);
  const states = measurementsVerdict(TEMPLATE).states;
  for (const [rule, state] of Object.entries(states)) assert.equal(state, "on", rule);
});

// ── the enforcement state is decided by the DOCUMENT, not by a global ────────
// A new refusal ships `on` when it can only meet records written after it and `audit` when it will
// meet records written before it. Retroactivity is a per-PROJECT fact, so it is decided per
// document off its own `schemaVersion`, and bumping that version is the act that engages
// enforcement.
test("SCHEMA: a v1 ledger AUDITS the retroactive rules and a v2 ledger ENFORCES them", () => {
  for (const rule of ["temporal", "ratio", "bound", "instrument"]) {
    assert.equal(ruleState({ schemaVersion: 1 }, rule), "audit", rule);
    assert.equal(ruleState({ schemaVersion: 2 }, rule), "on", rule);
    assert.equal(ruleState({}, rule), "audit", `${rule}: an unversioned ledger is a v1 ledger`);
  }
  // A rule that is not retroactive is on unconditionally.
  assert.equal(ruleState({ schemaVersion: 1 }, "retraction"), "on");
});

test("SCHEMA: the environment override moves in BOTH directions", () => {
  const prev = process.env.PLAYDREAMS_TEMPORAL_ENFORCEMENT;
  try {
    process.env.PLAYDREAMS_TEMPORAL_ENFORCEMENT = "off";
    assert.equal(
      ruleState({ schemaVersion: 2 }, "temporal"),
      "off",
      "an override can force a rule DOWN",
    );
    process.env.PLAYDREAMS_TEMPORAL_ENFORCEMENT = "on";
    assert.equal(
      ruleState({ schemaVersion: 1 }, "temporal"),
      "on",
      "and UP, to test a migration before committing to it",
    );
  } finally {
    if (prev === undefined) delete process.env.PLAYDREAMS_TEMPORAL_ENFORCEMENT;
    else process.env.PLAYDREAMS_TEMPORAL_ENFORCEMENT = prev;
  }
});

test("AUDIT: a v1 ledger REPORTS the temporal finding and refuses nothing", () => {
  // The migration path, and the reason it is not a retro-block: the rule runs, the hit is reported
  // with its denominator, and the ledger still validates. Fixing the record and bumping the version
  // is what turns the report into a refusal.
  const doc = {
    schemaVersion: 1,
    measurements: [base({ kind: "structure", startAnchored: true, progressReadout: "Matches 0" })],
  };
  const v = measurementsVerdict(doc);
  assert.equal(v.ok, true, `a v1 ledger must not be retro-blocked: ${v.problems.join(" · ")}`);
  assert.match(v.audits.join("\n"), /must declare `temporalProperty`/);
  assert.equal(v.states.temporal, "audit");
  // ...and the same document at v2 is refused.
  assert.equal(measurementsVerdict({ ...doc, schemaVersion: 2 }).ok, false);
});

// ── the empty-ledger contract ────────────────────────────────────────────────
// FOUR states, not one. Absent and malformed used to be the same branch and they mean opposite
// things; `measurements: []` was already right; and the fourth — N records of which zero reach a
// given rule — was silent, which is the real vacuous case.
test("EMPTY 1+2: an ABSENT ledger and a MALFORMED one are distinguishable states", () => {
  const dir = makeTempDir("meas-empty-");
  const missing = join(dir, "nope.json");
  const broken = join(dir, "broken.json");
  writeFileSync(broken, "{ this is not json");
  assert.equal(loadMeasurements(missing).state, "absent");
  assert.equal(loadMeasurements(missing).doc, null);
  const bad = loadMeasurements(broken);
  assert.equal(bad.state, "malformed");
  assert.equal(bad.doc, null);
  assert.ok(
    bad.error,
    "a malformed ledger carries the parse error, because the remedy is to fix the file",
  );
});

test("EMPTY 1+2+3: the CLI exits absent / 1 / 1, and the two failures do not read alike", () => {
  const dir = makeTempDir("meas-cli-");
  const broken = join(dir, "broken.json");
  const empty = join(dir, "empty.json");
  writeFileSync(broken, "{ this is not json");
  writeFileSync(empty, JSON.stringify({ schemaVersion: 2, measurements: [] }));
  const run = (f) =>
    spawnSync(process.execPath, [SCRIPT, "--file", f, "--spans", join(dir, "none.json")], {
      windowsHide: true,
      encoding: "utf8",
    });

  const absent = run(join(dir, "nope.json"));
  assert.equal(absent.status, EXIT.absent, "an unmeasured project is not failed and not passed");
  assert.notEqual(
    EXIT.absent,
    EXIT.unverifiable,
    "and it does not share a code with 'the ledger is here and has findings'",
  );
  assert.match(absent.stderr, /this project has recorded no footage-derived measurement/);
  assert.match(absent.stderr, /it is NOT a pass/);
  assert.match(
    absent.stderr,
    /if a caller DECLARED this ledger/,
    "the caller is told whose failure this is",
  );

  const malformed = run(broken);
  assert.equal(malformed.status, EXIT.fail);
  assert.match(malformed.stderr, /is not readable JSON/);
  assert.match(malformed.stderr, /the remedy is to fix the file rather than to take measurements/);
  assert.doesNotMatch(
    malformed.stderr,
    /recorded no footage-derived measurement/,
    "the two states must not share a message",
  );

  const none = run(empty);
  assert.equal(none.status, EXIT.fail);
  assert.match(none.stderr, /measurements\[\] is empty/);
});

test("EMPTY 4: a rule that reached NOTHING says NOT EXERCISED and does not block", () => {
  // THE ANTI-VACUITY ASSERTION FOR THIS WHOLE PORT. A 2D project with 40 layout records legitimately
  // never exercises the temporal rule, so refusing there would be a rule firing on the absence of
  // its own subject — but a check that examined nothing must not report the same colour as one that
  // passed, and the reach on the line is what makes that legible.
  const measurements = Array.from({ length: 40 }, (_, i) => ({
    ...base({
      id: `M-${String(100 + i).padStart(3, "0")}`,
      kind: "layout",
      aspect: "20:9",
      resolution: "1080x2400",
    }),
  }));
  const v = measurementsVerdict({ schemaVersion: 2, measurements });
  assert.equal(v.ok, true, v.problems.join(" · "));
  assert.equal(v.reach.temporal.reached, 0);
  assert.equal(v.reach.temporal.of, 40);
  assert.equal(v.reach.retraction.reached, 0);
  assert.equal(v.reach.bound.reached, 0);
  assert.equal(
    v.reach.ratio.reached,
    40,
    "every record carries a `what`, so the ratio rule reaches all of them",
  );
  const line = reachLine(v);
  assert.match(line, /temporal 0 of 40 \(NOT EXERCISED\)/);
  assert.match(line, /retraction 0 of 40 \(NOT EXERCISED\)/);
  assert.match(line, /ratio 40 of 40/);
  assert.doesNotMatch(line, /ratio 40 of 40 \(NOT EXERCISED\)/);
});

test("EMPTY 4: the reach line reaches the CLI banner on a passing run", () => {
  const dir = makeTempDir("meas-reach-");
  const f = join(dir, "layout.json");
  writeFileSync(
    f,
    JSON.stringify({
      schemaVersion: 2,
      measurements: Array.from({ length: 40 }, (_, i) =>
        base({
          id: `M-${String(100 + i).padStart(3, "0")}`,
          kind: "layout",
          aspect: "20:9",
          resolution: "1080x2400",
        }),
      ),
    }),
  );
  const r = spawnSync(process.execPath, [SCRIPT, "--file", f, "--spans", join(dir, "none.json")], {
    windowsHide: true,
    encoding: "utf8",
  });
  assert.equal(r.status, EXIT.pass, r.stderr);
  assert.match(r.stdout, /rule reach: /);
  assert.match(r.stdout, /temporal 0 of 40 \(NOT EXERCISED\)/);
});

// ── the temporal enumeration ─────────────────────────────────────────────────
// A LEVEL IS A TEMPORAL OBJECT, NOT A SPATIAL SNAPSHOT. The frozen corpus is on disk rather than
// built inline, where the next edit can quietly relax it. A check that has not been seen FIRING on
// bad.json and PASSING on good.json is a check nobody has evidence about.
const temporalFixture = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`./__fixtures__/temporal-enumeration/${name}.json`, import.meta.url),
      "utf8",
    ),
  );
const TEMPORAL_BAD = temporalFixture("bad");
const TEMPORAL_GOOD = temporalFixture("good");
const SPANS_GOOD = temporalFixture("spans-good");
const tRec = (doc, id) => doc.measurements.find((m) => m.id === id);
const tProblems = (doc, id) => {
  const m = tRec(doc, id);
  return [...temporalProblems(m, `(${id})`), ...completenessRatioProblems(m, `(${id})`)].join("\n");
};

test("TEMPORAL T1: a depth claim anchored to the level START is refused, and the message names the inversion", () => {
  // THE DAMAGE ITSELF. This record satisfied the route's own structure rule — start-anchored,
  // progress readout cited as reading zero — and that rule marched it to the one frame the game
  // guarantees hides what the property measures.
  const p = tProblems(TEMPORAL_BAD, "M-940");
  assert.match(p, /the anchoring rule is INVERTED/);
  assert.match(p, /the one frame the game guarantees hides what this property measures/);
  assert.match(p, /sourced to the single worst available frame/);
});

test("TEMPORAL T2: a temporally-derived claim whose only evidence is one frame is refused outright", () => {
  // NOT a confidence cap. A single-frame extraction does not yield a partial level, it yields a
  // confident wrong one, because the frame looks complete and nothing in it signals what it hides.
  const p = tProblems(TEMPORAL_BAD, "M-941");
  assert.match(p, /stands on ONE frame \(f_5100\)/);
  assert.match(p, /is not weak evidence, it is not evidence/);
  // ...and it is refused for THAT and nothing else: this record's span, reveal argument, population,
  // closure and bound are all present and valid.
  assert.doesNotMatch(p, /INVERTED|must cite a named|must carry `enumeration\.revealEvents`/);
});

test("TEMPORAL T3: a temporal property must cite a named span, not a bare frame", () => {
  const p = tProblems(TEMPORAL_BAD, "M-942");
  assert.match(p, /must cite a named `enumeration\.spanRef` rather than a bare frame/);
  assert.match(p, /a window with no id gets re-derived by every agent that needs it/);
});

test("TEMPORAL T4: an enumeration with no reveal argument is refused", () => {
  const p = tProblems(TEMPORAL_BAD, "M-943");
  assert.match(p, /must carry `enumeration\.revealEvents`/);
  assert.match(p, /no account of how anything hidden became visible/);
});

test("TEMPORAL T5: a reveal event outside the record's own frames, or through an invented channel, is refused", () => {
  const p = tProblems(TEMPORAL_BAD, "M-944");
  assert.match(p, /cites f_9999, which falls outside the window this record declares/);
  assert.match(p, /`channel` must be one of/);
  // The channel enum is not decoration: it is what decides a reveal's evidential weight, and the
  // weight is not the author's to name.
  assert.match(p, /destruction-reveal and rotation-reveal are geometric and decisive/);
});

test("TEMPORAL T6: a lattice-complete census is a LOWER bound and must say so", () => {
  // That is how a lower bound becomes an exact value without anyone deciding to promote it.
  const p = tProblems(TEMPORAL_BAD, "M-945");
  assert.match(p, /makes this value a LOWER BOUND and the record must declare `bound: "lower"`/);
  assert.match(p, /cannot report more than the lattice has cells/);
});

test("TEMPORAL T7: the completeness ratio reaches a record that declared NOTHING", () => {
  // THE ONE EDGE THAT DOES NOT DEPEND ON AN AUTHOR DECLARING ANYTHING. M-946 is a plain `count`
  // record with no `temporalProperty` and no `enumeration` — invisible to every other rule here —
  // and its notes carry the exact sentence that made the flat verdict look rigorous.
  const m = tRec(TEMPORAL_BAD, "M-946");
  assert.equal(m.temporalProperty, undefined);
  assert.deepEqual(
    temporalProblems(m, "(M-946)"),
    [],
    "no declaration, so no temporal rule applies",
  );
  const p = completenessRatioProblems(m, "(M-946)").join("\n");
  assert.match(
    p,
    /states a completeness ratio \("64 of 64"\) without declaring `enumeration\.population`/,
  );
  assert.match(p, /accounts for 100% of what it can see whether the stack is one rank deep or six/);
});

test("TEMPORAL T8: a structure claim that names no temporal property is refused — the question must exist", () => {
  // A checklist silent on a question cannot even produce an `unknown` for it. M-947 is impeccable
  // under the OLD rule, which is exactly the point.
  const m = tRec(TEMPORAL_BAD, "M-947");
  assert.equal(
    m.startAnchored,
    true,
    "start-anchored with its progress readout cited — the old rule passes it",
  );
  const p = temporalProblems(m, "(M-947)").join("\n");
  assert.match(p, /must declare `temporalProperty`/);
  assert.match(p, /A level is a temporal object, not a spatial snapshot/);
});

test("TEMPORAL T9: the EARLY half of the split is still enforced", () => {
  // The finding splits anchoring by property; it does not weaken the start-anchor rule for the
  // properties it was right about. A budget counted from mid-run measures what REMAINED.
  const p = tProblems(TEMPORAL_BAD, "M-948");
  assert.match(p, /anchors to the level START/);
  assert.match(p, /needs startAnchored:true/);
});

test("TEMPORAL T10: an OPEN enumeration cannot be carried at high confidence", () => {
  const p = tProblems(TEMPORAL_BAD, "M-949");
  assert.match(p, /confidence:"high" on an enumeration whose closure basis is "open"/);
  assert.match(p, /it does not know what it is still missing/);
});

test("TEMPORAL: a missing enumeration does not suppress the checks that would have read it", () => {
  // The worst record must not get the thinnest error report: an early return on the missing object
  // would hide every check that would have read it.
  const p = temporalProblems(
    { ...tRec(TEMPORAL_BAD, "M-947"), temporalProperty: "depth" },
    "(x)",
  ).join("\n");
  for (const expected of [
    /requires an `enumeration`/,
    /it is not evidence/,
    /must cite a named `enumeration\.spanRef`/,
    /`enumeration\.revealEvents`/,
    /`enumeration\.closure`/,
    /`enumeration\.population`/,
  ])
    assert.match(p, expected);
});

test("TEMPORAL: every record in the frozen BAD corpus is refused, and every one in the GOOD corpus passes", () => {
  // The whole-corpus statement, so a record cannot be quietly dropped from the demonstration.
  assert.equal(TEMPORAL_BAD.measurements.length, 10);
  assert.equal(TEMPORAL_GOOD.measurements.length, 6);
  for (const m of TEMPORAL_BAD.measurements) {
    const p = [...temporalProblems(m, `(${m.id})`), ...completenessRatioProblems(m, `(${m.id})`)];
    assert.ok(p.length, `${m.id} was frozen as a defect and is no longer refused: ${m._defect}`);
  }
  for (const m of TEMPORAL_GOOD.measurements) {
    const p = [...temporalProblems(m, `(${m.id})`), ...completenessRatioProblems(m, `(${m.id})`)];
    assert.deepEqual(p, [], `${m.id} is a correct record and must pass`);
  }
});

test("TEMPORAL: the scope is narrow — a layout constant, a colour and a UI box are untouched", () => {
  // A rule that made every measurement owe a window would be refused as ceremony within a day, and
  // would deserve to be. Only `structure` is temporal by kind; everything else is opt-in.
  assert.deepEqual(TEMPORAL_KINDS, ["structure"]);
  for (const kind of ["layout", "colour", "timing", "count", "ui-element"])
    assert.deepEqual(
      temporalProblems({ ...base(), kind }, "(x)"),
      [],
      `${kind} must not be forced into an enumeration`,
    );
});

test("CEILING: a termination rule written as `timing` is out of temporal reach and the banner says so", () => {
  // THE EXECUTABLE FORM OF THE KNOWN LIMITATION. `temporalProperty` is author-declared on every kind
  // but `structure`, so a termination condition recorded as a `timing` measurement is invisible to
  // every check in this rule. That gap is NOT closed by widening TEMPORAL_KINDS — that would make
  // the declaration mandatory on records that mostly have no temporal property, which is the shape
  // of a rule that gets switched off. It is MEASURED instead, as a number on the verdict line.
  const termination = timing({
    id: "M-060",
    what: "what ends the level: the last plank clears the deck",
    value: 1,
  });
  assert.ok(
    !RULE_REACH.temporal(termination),
    "a termination rule written as `timing` is OUT of temporal reach",
  );
  assert.deepEqual(
    temporalProblems(termination, "(x)"),
    [],
    "and nothing in the temporal rule can see it",
  );
  const v = measurementsVerdict({
    schemaVersion: 2,
    measurements: [
      termination,
      base({
        id: "M-061",
        kind: "structure",
        temporalProperty: "resource-budget",
        startAnchored: true,
        progressReadout: "Balls 22",
      }),
    ],
  });
  assert.equal(v.reach.temporal.reached, 1, "one of the two records is in scope");
  assert.equal(v.reach.temporal.of, 2);
  assert.match(reachLine(v), /temporal 1 of 2/);
});

test("evidenceFrames is the UNION of every place a record cites a frame", () => {
  // A reveal event IS a second observation; a rule that counted only one field would refuse an
  // honest record that did its looking in the right place.
  const m = {
    citation: { frame: "clip-01__native29p6__f_00100.png" },
    enumeration: {
      frames: ["clip-01__native29p6__f_00200.png"],
      revealEvents: [{ atFrame: "clip-01__native29p6__f_00300.png" }],
    },
    behavioural: { sampleFrames: ["clip-01__native29p6__f_00400.png"] },
  };
  assert.deepEqual(
    [...evidenceFrames(m)].sort((a, b) => a - b),
    [100, 200, 300, 400],
  );
  assert.equal(evidenceFrames({}).size, 0);
});

test("TEMPORAL: the whole rule runs end to end through the CLI, on the frozen corpora", () => {
  const dir = makeTempDir("temporal-");
  const bad = join(dir, "bad.json");
  const good = join(dir, "good.json");
  const spans = join(dir, "spans.json");
  writeFileSync(bad, JSON.stringify(TEMPORAL_BAD));
  writeFileSync(good, JSON.stringify(TEMPORAL_GOOD));
  writeFileSync(spans, JSON.stringify(SPANS_GOOD));
  const run = (file) =>
    spawnSync(process.execPath, [SCRIPT, "--file", file, "--spans", spans], {
      windowsHide: true,
      encoding: "utf8",
    });
  const fired = run(bad);
  assert.equal(fired.status, EXIT.fail, "FIRED on the frozen bad corpus");
  assert.match(fired.stderr, /every rule ENFORCED/);
  assert.match(fired.stderr, /the anchoring rule is INVERTED/);
  const passed = run(good);
  assert.equal(
    passed.status,
    EXIT.pass,
    `PASSED on the frozen good corpus, else: ${passed.stderr}`,
  );
  assert.match(passed.stdout, /every rule ENFORCED/);
  assert.match(passed.stdout, /spanCited=3/);
});

test("TEMPORAL: a spanRef must resolve, and must be the window it names", () => {
  // An id pointing at nothing reads as corroboration, and an id pointing at a DIFFERENT clip, a
  // different extraction rate, or a window the record's own frames fall outside of is worse,
  // because it looks checked.
  const ok = tRec(TEMPORAL_GOOD, "M-1010");
  const under = (m) =>
    measurementsVerdict({ schemaVersion: 2, measurements: [m] }, { spans: SPANS_GOOD })
      .problems.filter((s) => s.includes("span"))
      .join("\n");
  assert.equal(under(ok), "", "a record whose window sits inside the span it cites raises nothing");
  assert.match(
    under({ ...ok, enumeration: { ...ok.enumeration, spanRef: "level-999-clear" } }),
    /is not in the span registry/,
  );
  assert.match(
    under({ ...ok, citation: { ...ok.citation, clip: "clip-06" } }),
    /frame indices are not comparable across clips/,
  );
  assert.match(
    under({
      ...ok,
      enumeration: {
        ...ok.enumeration,
        frames: [...ok.enumeration.frames, "clip-01__native29p6__f_09999.png"],
      },
    }),
    /falls outside span "level-860-clear"/,
  );
});

// ── the completeness ratio's own false positives ─────────────────────────────
// MEASURED ON A LIVE CORPUS, 2026-08-17. Switching the rule on returned six hits and TWO of them
// were slash-separated MEASUREMENT LISTS, not ratios — a 33% false-positive rate on the only corpus
// it had ever been run against. The strings below are frozen verbatim so the narrowing cannot be
// quietly undone.
const RATIO_LISTS = temporalFixture("ratio-lists");

test("RATIO: the narrowing guards ship with the rule — a value list is not a completeness ratio", () => {
  const p = (id) => completenessRatioProblems(tRec(RATIO_LISTS, id), `(${id})`);
  // Verbatim from the source record: "widths 67/70/65/65". The `65/65` is two measured widths.
  assert.deepEqual(
    p("M-970"),
    [],
    "a measured width list must not be read as a completeness claim",
  );
  // Verbatim from the source record: "flakes 53/52/49.5 px major and 34/34/32 px minor".
  assert.deepEqual(p("M-971"), [], "three per-frame readings are not a ratio either");
  // AND THE NARROWING MUST NOT COST THE CATCH — all three of these are real ratios.
  assert.match(
    p("M-972").join("\n"),
    /states a completeness ratio \("27\/27"\)/,
    "a two-term slash ratio is still caught",
  );
  assert.match(
    p("M-973").join("\n"),
    /states a completeness ratio \("6 of 6"\)/,
    "the `of` spelling is untouched",
  );
  assert.match(
    p("M-974").join("\n"),
    /states a completeness ratio \("64 of 64"\)/,
    "the original defect is still caught",
  );
});

test("RATIO: the guards are load-bearing — stripping either one reintroduces the 33% error", () => {
  // THE ALL-OR-NOTHING CONDITION, AS A MECHANISM RATHER THAN AN INTENTION. This asserts the source
  // text of the rule still contains both narrowing regexes and the equality-and-magnitude guard, so
  // a future edit that takes the rule and drops the narrowing is a red suite rather than a review
  // finding. The rule is measured 33% wrong without them.
  const src = readFileSync(SCRIPT, "utf8");
  assert.match(
    src,
    /const SLASH_RUN_BEFORE = \/\\d\\s\*\\\/\\s\*\$\//,
    "the leading slash-run guard must exist",
  );
  assert.match(
    src,
    /const SLASH_RUN_AFTER = \/\^\\s\*\\\/\\s\*\\d\//,
    "the trailing slash-run guard must exist",
  );
  assert.match(
    src,
    /if \(g\[1\] !== g\[2\] \|\| Number\(g\[1\]\) <= 1\) continue;/,
    "the equality-and-magnitude guard must exist",
  );
  // `1/1` never fires, which is what the magnitude half of that guard buys.
  assert.deepEqual(completenessRatioProblems({ notes: "1 of 1 pass" }, "(x)"), []);
});

test("RATIO: naming the population is what clears it — the number never changes", () => {
  const m = tRec(RATIO_LISTS, "M-974");
  assert.deepEqual(
    completenessRatioProblems(
      { ...m, enumeration: { population: "visible front-face cells of the 8x8 lattice" } },
      "(x)",
    ),
    [],
    "the same 64 stops reading as an exhaustive census once it says what it is complete with respect to",
  );
  assert.match(
    completenessRatioProblems({ ...m, enumeration: { population: "   " } }, "(x)").join("\n"),
    /without declaring `enumeration\.population`/,
    "a blank population is not a population",
  );
});

// ── retraction: the record that no longer makes a claim ──────────────────────
const RETRACTION = temporalFixture("retraction");
const rProblems = (id) =>
  measurementsVerdict(RETRACTION)
    .problems.filter((s) => s.includes(`(${id})`))
    .join("\n");

test("RETRACTION: the withdrawal's own contract is enforced, field by field", () => {
  assert.deepEqual(RETRACTION_STATUSES, ["superseded", "unbacked"]);
  assert.match(rProblems("M-980"), /`retraction\.status` must be one of superseded \| unbacked/);
  assert.match(rProblems("M-980"), /`retraction\.reason` must say what is wrong with this record/);
  assert.match(rProblems("M-980"), /`retraction\.date` must record WHEN/);
  assert.match(rProblems("M-981"), /must name the record that replaces it in `by`/);
  assert.match(rProblems("M-985"), /must carry a `remedy`/);
});

test("RETRACTION: a supersessor must EXIST, must not be the record itself, and must still be standing", () => {
  // A pointer at nothing reads as a correction, self-reference is the cheapest way to look
  // corrected, and a chain of retractions retires a question with nothing left standing.
  assert.match(rProblems("M-982"), /retraction\.by cites M-9999, which is not in this record/);
  assert.match(rProblems("M-983"), /names M-983 — its OWN id/);
  assert.match(rProblems("M-984"), /cites M-985, which is ITSELF retracted/);
});

test("RETRACTION: it silences the temporal rule and NOTHING else", () => {
  // This is what keeps it from being an exemption. M-986 is validly retracted — status, reason,
  // remedy and date all present — and is still refused for the ordinary defects any record is
  // refused for.
  const p = rProblems("M-986");
  assert.match(p, /no evidenceImage/);
  assert.match(p, /sourceRegion must name what is IN it/);
  assert.doesNotMatch(
    p,
    /temporalProperty|revealEvents|enumeration/,
    "the temporal contract is what it buys, and only that",
  );
});

test("RETRACTION: the two live shapes pass whole — a superseded defect and an unbacked gap", () => {
  const v = measurementsVerdict(RETRACTION);
  for (const id of ["M-990", "M-991", "M-992"])
    assert.deepEqual(
      v.problems.filter((s) => s.includes(`(${id})`)),
      [],
      `${id} is a correctly-withdrawn or live record and must pass`,
    );
  // M-990 IS THE DEFECT AND IS NOT EDITED INTO LOOKING CORRECT: still start-anchored, still value 1,
  // still carrying "64 of 64" in its notes. Withdrawing the claim is what makes it legal.
  const dead = tRec(RETRACTION, "M-990");
  assert.equal(dead.startAnchored, true);
  assert.equal(dead.value, 1);
  assert.match(dead.notes, /64 of 64/);
  // ...and with the retraction removed it is refused again, by the inversion and by the ratio.
  const { retraction, ...live } = dead;
  const p = [...temporalProblems(live, "(x)"), ...completenessRatioProblems(live, "(x)")].join(
    "\n",
  );
  assert.match(p, /the anchoring rule is INVERTED/);
  assert.match(p, /states a completeness ratio \("64 of 64"\)/);
});

test("RETRACTION: withdrawals are counted, so a ledger cannot be emptied quietly", () => {
  const c = measurementsVerdict(RETRACTION).counts;
  assert.equal(
    c.retracted,
    9,
    "every record carrying the field is counted, including the one whose status is missing",
  );
  assert.equal(c.superseded, 5);
  assert.equal(c.unbacked, 3);
  // The headline count is the FIELD, not the status, so a malformed withdrawal cannot slip out of
  // the tally by declining to say which kind it is.
  assert.equal(c.retracted - c.superseded - c.unbacked, 1);
});

// ── the bound, checked on EVERY record ───────────────────────────────────────
test("BOUND: membership is checked in recordProblems, which runs on every kind", () => {
  // Deliberately NOT inside the temporal rule, whose reach is `structure`-only: a floor or a ceiling
  // is a property any numeric claim can have, and this is the escape hatch the instrument-ceiling
  // rule needs. A hatch only some records can reach is not a hatch.
  assert.deepEqual(BOUND_KINDS, ["exact", "lower", "upper"]);
  for (const kind of ["layout", "colour", "timing", "count", "structure"])
    assert.match(
      recordProblems({ ...base(), kind, bound: "floor" }, 0).join("\n"),
      /`bound` must be one of exact \| lower \| upper/,
      kind,
    );
  for (const bound of BOUND_KINDS)
    assert.doesNotMatch(
      recordProblems({ ...base(), bound }, 0).join("\n"),
      /`bound` must be one of/,
      bound,
    );
  // Absent is legal — the field is optional, and a rule that demanded it everywhere would be
  // declaring a hedge on records that have none.
  assert.doesNotMatch(recordProblems(base(), 0).join("\n"), /`bound` must be one of/);
});

// ── the instrument ceiling ───────────────────────────────────────────────────
// A MEASUREMENT EQUAL TO ITS INSTRUMENT'S MAXIMUM IS A LOWER BOUND, NOT A VALUE. The corpus is on
// disk, in the same shape as the temporal one and for the same reason: a check that has not been seen
// FIRING on bad.json and PASSING on good.json is a check nobody has evidence about.
const instrumentFixture = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`./__fixtures__/instrument-ceiling/${name}.json`, import.meta.url),
      "utf8",
    ),
  );
const INSTRUMENT_BAD = instrumentFixture("bad");
const INSTRUMENT_GOOD = instrumentFixture("good");
const iRec = (doc, id) => doc.measurements.find((m) => m.id === id);
const iProblems = (doc, id) => instrumentProblems(iRec(doc, id), `(${id})`).join("\n");

test("INSTRUMENT A: a reading at its instrument's maximum is refused as a value, and the SAME number passes as a floor", () => {
  // THE CASE ITSELF: a census of a bounded lattice reporting the lattice's own size. The record is
  // correct in every field, and that is what makes it dangerous — the reading is saturated, so it
  // cannot tell "exactly 64" from "more than 64".
  const p = iProblems(INSTRUMENT_BAD, "M-860");
  assert.match(p, /value 64 is at or above the maximum 64 its own instrument can return/);
  assert.match(p, /an instrument at saturation reports a LOWER BOUND, not a value/);
  assert.match(p, /cannot distinguish "exactly 64" from "more than 64"/);
  // The remedy costs the confident reading, not the measurement: same census, same 64.
  assert.equal(iRec(INSTRUMENT_GOOD, "M-870").value, iRec(INSTRUMENT_BAD, "M-860").value);
  assert.deepEqual(instrumentProblems(iRec(INSTRUMENT_GOOD, "M-870"), "(x)"), []);
});

test("INSTRUMENT A: the ceiling reaches a kind the temporal rule cannot, and a wrong bound does not clear it", () => {
  // A gap detector that only searches a 240 px window, returning 240. `bound: "exact"` is the
  // confident reading the arithmetic contradicts — only `lower` is compatible with saturation. This
  // record is a `layout` constant, which no temporal check can see.
  const p = iProblems(INSTRUMENT_BAD, "M-861");
  assert.match(p, /value 240 is at or above the maximum 240/);
  assert.deepEqual(
    temporalProblems(iRec(INSTRUMENT_BAD, "M-861"), "(x)"),
    [],
    "the temporal rule cannot see this record at all",
  );
  // ...and the other remedy: re-derive with an instrument whose reach exceeds the answer.
  assert.deepEqual(instrumentProblems(iRec(INSTRUMENT_GOOD, "M-871"), "(x)"), []);
  assert.equal(
    iRec(INSTRUMENT_GOOD, "M-871").value,
    240,
    "the number is unchanged; the instrument is what changed",
  );
});

test('INSTRUMENT: a reading ABOVE its ceiling is incoherent, and bound:"lower" cannot launder it', () => {
  // The hedge is declared on this record and it is still refused, because the remedy is different:
  // one of the two numbers is wrong, or the value did not come out of the instrument named.
  const m = iRec(INSTRUMENT_BAD, "M-862");
  assert.equal(m.bound, "lower");
  const p = iProblems(INSTRUMENT_BAD, "M-862");
  assert.match(p, /value 70 EXCEEDS the maximum 64 its own instrument can return/);
  assert.match(
    p,
    /a reading above its ceiling is not a floor, it is a record contradicting itself/,
  );
  assert.doesNotMatch(
    p,
    /at or above/,
    "the saturation line is the OTHER defect and must not double up on a declared floor",
  );
});

test("INSTRUMENT B: a `count` owes a declared instrument — and it is the only kind that does", () => {
  // THE DECLARATION, NOT A DETECTION. "Did this number come out of an enumerating instrument?" is not
  // decidable from a record: a number carries no trace of what could not have exceeded it, and the
  // only fields that could hint at one are prose — which is the detector that already shipped 33%
  // wrong here. So the obligation is placed where the author has ALREADY declared it: `count` is by
  // definition the output of an enumeration.
  assert.deepEqual(ENUMERATING_KINDS, ["count"]);
  const p = iProblems(INSTRUMENT_BAD, "M-863");
  assert.match(p, /a `count` is the output of an enumeration/);
  assert.match(p, new RegExp(`declare \`instrument\` \\{${INSTRUMENT_FIELDS.join(", ")}\\}`));
  assert.match(p, /cannot be inferred from the number/);
  for (const kind of ["layout", "colour", "timing", "structure", "ui-element"])
    assert.deepEqual(
      instrumentProblems({ ...base(), kind, instrument: undefined }, "(x)"),
      [],
      `${kind} is not a tally and must not be forced to declare a ceiling`,
    );
});

test("INSTRUMENT B: the rule reads NO prose — a record that sounds like a census is untouched", () => {
  // The completeness-ratio rule is the one that reads text, and it is the one measured 33% wrong on
  // first contact with a live corpus. This rule runs off two declared numbers and nothing else.
  const shouting = {
    ...base(),
    kind: "layout",
    aspect: "20:9",
    resolution: "1080x2400",
    what: "all 64 of 64 lattice cells accounted for, complete census, every cell",
    notes: "exhaustive: 64/64, nothing omitted",
    instrument: undefined,
  };
  assert.deepEqual(instrumentProblems(shouting, "(x)"), []);
});

test("INSTRUMENT B: the escape is one line, and it cannot be an empty field", () => {
  // Most counts have no ceiling, and saying so is a sentence rather than a re-derivation — that is
  // what keeps the declaration from being a tax. `null` is NOT that sentence: a placeholder must
  // never read as "there is nothing here to check".
  assert.equal(iRec(INSTRUMENT_GOOD, "M-872").instrument.maximum, INSTRUMENT_UNBOUNDED);
  assert.deepEqual(instrumentProblems(iRec(INSTRUMENT_GOOD, "M-872"), "(x)"), []);
  assert.match(
    iProblems(INSTRUMENT_BAD, "M-864"),
    /An empty field is a placeholder, not a declaration/,
  );
});

test("INSTRUMENT C: the shape cannot be satisfied by the right key names with nothing in them", () => {
  const nulls = iProblems(INSTRUMENT_BAD, "M-864");
  assert.match(nulls, /`instrument\.of` must name the instrument/);
  assert.match(nulls, /`instrument\.maximum` must be a finite number/);
  // A `why` that restates the number derives nothing, and the maximum is the one value here nobody
  // can check from outside.
  assert.match(
    iProblems(INSTRUMENT_BAD, "M-865"),
    /`instrument\.why` must say where that maximum comes from/,
  );
  assert.match(
    iProblems(INSTRUMENT_BAD, "M-866"),
    /`instrument` must be an object \{of, maximum, why\}/,
  );
  // A malformed maximum is reported and then NOT compared — a check that reads past it would report
  // the colour of one that passed.
  assert.doesNotMatch(nulls, /at or above|EXCEEDS/);
});

test("INSTRUMENT: it lives in recordProblems, which runs on every record — not in the temporal rule", () => {
  // `temporalProblems` reaches `structure` records and declared temporal properties only, and that is
  // exactly the reach this rule has to exceed: the motivating case was a `count`.
  const saturated = iRec(INSTRUMENT_BAD, "M-860");
  assert.deepEqual(temporalProblems(saturated, "(x)"), [], "the temporal rule cannot see it");
  assert.match(
    recordProblems(saturated, 0).join("\n"),
    /an instrument at saturation reports a LOWER BOUND/,
  );
  assert.ok(RULE_REACH.instrument(saturated));
  assert.ok(
    RULE_REACH.instrument({ kind: "count", value: 3 }),
    "a count owes one, so it is in scope even undeclared",
  );
  assert.ok(!RULE_REACH.instrument({ kind: "colour", value: 3 }));
});

test("INSTRUMENT: every record in the frozen BAD corpus is refused, and every one in the GOOD corpus passes", () => {
  assert.equal(INSTRUMENT_BAD.measurements.length, 7);
  assert.equal(INSTRUMENT_GOOD.measurements.length, 5);
  for (const m of INSTRUMENT_BAD.measurements)
    assert.ok(
      instrumentProblems(m, `(${m.id})`).length,
      `${m.id} was frozen as a defect and is no longer refused: ${m._defect}`,
    );
  for (const m of INSTRUMENT_GOOD.measurements)
    assert.deepEqual(
      instrumentProblems(m, `(${m.id})`),
      [],
      `${m.id} is a correct record and must pass`,
    );
});

test("INSTRUMENT: a ledger with no tally and no declared instrument says NOT EXERCISED", () => {
  // The anti-vacuity half. A project whose ledger holds no `count` and declares no instrument has not
  // been checked by this rule, and the banner must say so rather than printing the colour of a pass.
  const v = measurementsVerdict({
    schemaVersion: 2,
    measurements: [
      base({ id: "M-100", kind: "layout", aspect: "20:9", resolution: "1080x2400" }),
      base({ id: "M-101", kind: "layout", aspect: "20:9", resolution: "1080x2400" }),
    ],
  });
  assert.equal(v.ok, true, v.problems.join(" · "));
  assert.equal(v.reach.instrument.reached, 0);
  assert.match(reachLine(v), /instrument 0 of 2 \(NOT EXERCISED\)/);
});

test("INSTRUMENT: the whole rule runs end to end through the CLI, on the frozen corpora", () => {
  const dir = makeTempDir("instrument-");
  const bad = join(dir, "bad.json");
  const good = join(dir, "good.json");
  writeFileSync(bad, JSON.stringify(INSTRUMENT_BAD));
  writeFileSync(good, JSON.stringify(INSTRUMENT_GOOD));
  const run = (file) =>
    spawnSync(process.execPath, [SCRIPT, "--file", file, "--spans", join(dir, "none.json")], {
      windowsHide: true,
      encoding: "utf8",
    });
  const fired = run(bad);
  assert.equal(fired.status, EXIT.fail, "FIRED on the frozen bad corpus");
  assert.match(fired.stderr, /an instrument at saturation reports a LOWER BOUND/);
  assert.match(fired.stderr, /instrument 7 of 7/);
  const passed = run(good);
  assert.equal(
    passed.status,
    EXIT.pass,
    `PASSED on the frozen good corpus, else: ${passed.stderr}`,
  );
  assert.match(
    passed.stdout,
    /instrument 4 of 5/,
    "the timing record is out of reach and the line says so",
  );
});

// ── audit mode is a ramp, not a permanent opt-out ───────────────────────────
// THE DEFECT (2026-08-17 external review, finding #3). Enforcement keys off the ledger's OWN
// `schemaVersion`, and nothing ever forced the bump: this CLI exited PASS whenever only audit
// findings existed, so reference-route.mjs accepted a v1 ledger as a clean PASS. A project could
// sit at v1 forever, violating the temporal, ratio and bound rules, and read green.
//
// "Audit" means a rule refuses no RECORD. It never meant the DOCUMENT passes.
test("FIRES: a v1 ledger WITH audit findings is UNVERIFIABLE, not a PASS", () => {
  const dir = makeTempDir("meas-ramp-");
  const f = join(dir, "v1-with-findings.json");
  writeFileSync(
    f,
    JSON.stringify({
      schemaVersion: 1,
      measurements: [
        base({ kind: "structure", startAnchored: true, progressReadout: "Matches 0" }),
      ],
    }),
  );
  const r = spawnSync(process.execPath, [SCRIPT, "--file", f, "--spans", join(dir, "none.json")], {
    windowsHide: true,
    encoding: "utf8",
  });
  assert.equal(
    r.status,
    EXIT.unverifiable,
    `a v1 ledger with live findings must not exit PASS:\n${r.stdout}${r.stderr}`,
  );
  assert.match(r.stdout, /measurements: UNVERIFIED/);
  assert.match(r.stdout, /never meant the DOCUMENT passes/);
  assert.match(r.stdout, /the bump is what engages the retroactive rules/);
  // The banner names the CAUSE it actually found, and offers only the remedy that matches it.
  assert.match(r.stdout, /temporal=audit \(schemaVersion 1 < 2\)/);
  assert.doesNotMatch(
    r.stdout,
    /PLAYDREAMS_.*_ENFORCEMENT/,
    "no override is set here, so none is blamed",
  );
  // The RAMP is intact: nothing was refused, the finding is still reported as a finding.
  assert.match(r.stdout, /must declare `temporalProperty`/);
});

test("PASSES: a v1 ledger with ZERO findings is not penalised for its version", () => {
  const dir = makeTempDir("meas-ramp-ok-");
  const f = join(dir, "v1-clean.json");
  // A count declares its instrument here for the same reason it does anywhere: this test is about
  // the VERSION not being a penalty, so the record has to be free of findings on its own merits.
  writeFileSync(
    f,
    JSON.stringify({ schemaVersion: 1, measurements: [base({ kind: "count", instrument: TRAY })] }),
  );
  const r = spawnSync(process.execPath, [SCRIPT, "--file", f, "--spans", join(dir, "none.json")], {
    windowsHide: true,
    encoding: "utf8",
  });
  assert.equal(r.status, EXIT.pass, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /measurements: PASS/);
});

test("a v2 ledger with the SAME record still FAILS — audit mode is the only thing that changed", () => {
  const dir = makeTempDir("meas-ramp-v2-");
  const f = join(dir, "v2.json");
  writeFileSync(
    f,
    JSON.stringify({
      schemaVersion: 2,
      measurements: [
        base({ kind: "structure", startAnchored: true, progressReadout: "Matches 0" }),
      ],
    }),
  );
  const r = spawnSync(process.execPath, [SCRIPT, "--file", f, "--spans", join(dir, "none.json")], {
    windowsHide: true,
    encoding: "utf8",
  });
  assert.equal(r.status, EXIT.fail, "UNVERIFIABLE and FAIL are different states and must stay so");
});

// ── `off` may not buy a clean PASS ──────────────────────────────────────────
// THE DEFECT (2026-08-18 verification pass, F3-c). `PLAYDREAMS_<RULE>_ENFORCEMENT=off` DISCARDED the
// findings, so a rule overridden off ran, found live violations, and the document exited PASS —
// a check that cannot fail printing the same colour as one that passed, in its worst form, because
// the output is confident rather than merely quiet. `off` is now an accepted alias of `audit`: the
// finding is reported and nothing is refused, which is the whole of what the override was for.
const violatingV2 = (dir) => {
  const f = join(dir, "v2-violating.json");
  writeFileSync(
    f,
    JSON.stringify({
      schemaVersion: 2,
      measurements: [
        base({ kind: "structure", startAnchored: true, progressReadout: "Matches 0" }),
      ],
    }),
  );
  return f;
};

test("FIRES: ENFORCEMENT=off on a live violation is NOT a clean PASS — it reports and refuses", () => {
  const dir = makeTempDir("meas-off-");
  const f = violatingV2(dir);
  const r = spawnSync(process.execPath, [SCRIPT, "--file", f, "--spans", join(dir, "none.json")], {
    windowsHide: true,
    encoding: "utf8",
    env: { ...process.env, PLAYDREAMS_TEMPORAL_ENFORCEMENT: "off" },
  });
  assert.notEqual(
    r.status,
    EXIT.pass,
    `a rule switched off must not turn a live violation green:\n${r.stdout}${r.stderr}`,
  );
  assert.equal(
    r.status,
    EXIT.unverifiable,
    "and it is the same state as audit — reported, refused nothing",
  );
  assert.match(
    r.stdout,
    /must declare `temporalProperty`/,
    "the finding is PRINTED, not discarded",
  );
  assert.match(r.stdout, /`off` is an accepted alias of `audit`/);
});

test("FIRES: the banner blames the OVERRIDE when the override is the cause, and offers the remedy that works", () => {
  // The old banner said "schemaVersion 2 < 2 ... bump this ledger's own schemaVersion to 2" — a
  // false cause on a ledger already at the enforcing version, and a remedy that changes nothing.
  const dir = makeTempDir("meas-off-banner-");
  const f = violatingV2(dir);
  const r = spawnSync(process.execPath, [SCRIPT, "--file", f, "--spans", join(dir, "none.json")], {
    windowsHide: true,
    encoding: "utf8",
    env: { ...process.env, PLAYDREAMS_TEMPORAL_ENFORCEMENT: "off" },
  });
  assert.match(
    r.stdout,
    /temporal=off \(PLAYDREAMS_TEMPORAL_ENFORCEMENT\)/,
    "the true cause, named",
  );
  assert.match(
    r.stdout,
    /unset the PLAYDREAMS_\*_ENFORCEMENT override\(s\)/,
    "the remedy that would actually engage it",
  );
  assert.doesNotMatch(r.stdout, /schemaVersion 2 < 2/, "the false cause is gone");
  assert.doesNotMatch(
    r.stdout,
    /set this ledger's own schemaVersion to 2/,
    "and so is the remedy that would have done nothing — this ledger is already at 2",
  );
});

// ── the reach line survives into a caller's record ──────────────────────────
// The route keeps a fixed tail of this CLI's output and the reach line is not in it on any path
// where the number matters. It is extracted by a SHARED marker instead — so the marker has to be
// printed on every exit path, and a rename here has to be a rename in one place.
test("the reach line is printed with the shared marker on PASS, UNVERIFIED and FAIL alike", () => {
  const dir = makeTempDir("meas-reach-");
  const run = (f) =>
    spawnSync(process.execPath, [SCRIPT, "--file", f, "--spans", join(dir, "none.json")], {
      windowsHide: true,
      encoding: "utf8",
    });
  const write = (name, doc) => {
    const f = join(dir, name);
    writeFileSync(f, JSON.stringify(doc));
    return f;
  };
  const pass = run(
    write("pass.json", {
      schemaVersion: 2,
      measurements: [base({ kind: "count", instrument: TRAY })],
    }),
  );
  const unver = run(
    write("unver.json", {
      schemaVersion: 1,
      measurements: [
        base({ kind: "structure", startAnchored: true, progressReadout: "Matches 0" }),
      ],
    }),
  );
  const fail = run(
    write("fail.json", {
      schemaVersion: 2,
      measurements: [
        base({ kind: "structure", startAnchored: true, progressReadout: "Matches 0" }),
      ],
    }),
  );
  assert.equal(pass.status, EXIT.pass, `${pass.stdout}${pass.stderr}`);
  assert.equal(unver.status, EXIT.unverifiable, `${unver.stdout}${unver.stderr}`);
  assert.equal(fail.status, EXIT.fail, `${fail.stdout}${fail.stderr}`);
  for (const [label, r] of [
    ["pass", pass],
    ["unverified", unver],
    ["fail", fail],
  ])
    assert.match(
      `${r.stdout}${r.stderr}`,
      new RegExp(`${REACH_MARKER} \\S`),
      `${label} must carry the marker`,
    );
});

// ── the behavioural claim: multi-frame sampling, ENOUGH DISTANCE APART ──────
// THE FROZEN CORPUS IS THE REAL FAILURE, NOT AN INVENTED ONE. `bad.json` holds the shapes that
// actually shipped a wrong rule into a design document's executive summary on the R&D run this was
// ported from; `good.json` holds the re-test that refuted it. A check that has not been seen firing
// on the first and passing on the second is a check nobody has evidence about.
//
// EVERY FIXTURE HERE IS AT `schemaVersion: 2`, AND THAT IS LOAD-BEARING. These four rules are
// retroactive (`RETROACTIVE_RULES`), so on a v1 document they run in AUDIT and refuse nothing — a
// corpus left at v1 would demonstrate a refusal that does not happen. The ramp itself is asserted at
// the bottom of this block, where a v1 copy of the same corpus is shown to REPORT everything and
// refuse nothing.
const behFixture = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`./__fixtures__/behavioural-sampling/${name}.json`, import.meta.url),
      "utf8",
    ),
  );
const BEHAVIOURAL_BAD = behFixture("bad");
const BEHAVIOURAL_GOOD = behFixture("good");
const forId = (v, id) => v.problems.filter((s) => s.includes(`(${id})`));

test("BEHAVIOURAL: the frozen BAD corpus fails, one problem class per real failure", () => {
  const v = measurementsVerdict(BEHAVIOURAL_BAD);
  assert.equal(v.ok, false);
  // One frame, correctly measured, read as a statement about the game.
  assert.match(forId(v, "M-901").join("\n"), /must list its `sampleFrames`/);
  // Ten frames, all inside one hold.
  assert.match(forId(v, "M-902").join("\n"), /can lie entirely inside ONE steady state/);
  // Declared span, interval and count that do not multiply.
  assert.match(forId(v, "M-903").join("\n"), /disagrees with intervalMs/);
  assert.match(forId(v, "M-903").join("\n"), /disagrees with the cited frames/);
  // A guessed timescale carried at the confidence that did the damage.
  assert.match(forId(v, "M-904").join("\n"), /timescaleBasis:"assumed"/);
  // The purest form: a wide span and a flattering mean over a CLUSTERED sample set.
  assert.deepEqual(forId(v, "M-905").length, 1, "the clustering clause, and only it, fires here");
  assert.match(forId(v, "M-905")[0], /the samples are CLUSTERED/);
  // And every record its own `_defect` names is refused — the loop is what stops one of these
  // going quiet behind a rewrite of a rule its neighbour also happens to trip.
  for (const m of BEHAVIOURAL_BAD.measurements.filter((r) => r._defect))
    assert.ok(forId(v, m.id).length > 0, `${m.id} (${m._defect.slice(0, 48)}…) was NOT refused`);
});

test("BEHAVIOURAL: the frozen GOOD corpus — the 220-sample re-test — passes", () => {
  const v = measurementsVerdict(BEHAVIOURAL_GOOD);
  assert.deepEqual(v.problems, []);
  assert.equal(v.counts.behavioural, 2);
});

// THE DISCRIMINATOR EARNS ITS KEEP, and is shown not to be an escape hatch. M-905 and M-912 cite the
// SAME fourteen frames; only `samplingModel` differs. Following one process through time with 1.6 s
// of unobserved footage between samples is inadequate; observing seven independent occurrences at
// those same instants is exactly what the claim is about. The two must not receive one verdict.
test("BEHAVIOURAL: continuous and instances are different evidence over identical frames", () => {
  const cont = BEHAVIOURAL_BAD.measurements.find((m) => m.id === "M-905");
  const inst = BEHAVIOURAL_GOOD.measurements.find((m) => m.id === "M-912");
  assert.deepEqual(cont.behavioural.sampleFrames, inst.behavioural.sampleFrames, "same evidence");
  assert.match(recordProblems(cont, 0).join("\n"), /samples are CLUSTERED/);
  assert.deepEqual(recordProblems(inst, 0), []);
});

// AND THE EVASION DOES NOT WORK. The span-coverage rule is model-independent, so relabelling the
// clustered record as a population of instances buys nothing: ten consecutive frames are not ten
// instances of a 1650 ms cycle either.
test('BEHAVIOURAL: declaring the clustered record "instances" does not rescue it', () => {
  const clustered = BEHAVIOURAL_BAD.measurements.find((m) => m.id === "M-902");
  const relabelled = {
    ...clustered,
    behavioural: { ...clustered.behavioural, samplingModel: "instances" },
  };
  assert.match(
    recordProblems(relabelled, 0).join("\n"),
    /0\.18 of one period, where 2 are required/,
  );
});

test("BEHAVIOURAL: samplingModel is required and has no default — the choice must be visible", () => {
  const noModel = structuredClone(BEHAVIOURAL_GOOD.measurements[0]);
  delete noModel.behavioural.samplingModel;
  assert.match(recordProblems(noModel, 0).join("\n"), /must be one of continuous \| instances/);
});

// THE ONE THAT MATTERS. A check that asked "more than one frame?" would have PASSED the claim that
// cost the R&D run its most load-bearing conclusion — ten frames were cited, the citation was
// complete, the evidence image was there, and the declared span, interval and count all multiply
// correctly. Every count-shaped and consistency-shaped test on the record is GREEN. It is refused
// only because ~304 ms of sampling cannot speak about a 1650 ms cadence.
test("BEHAVIOURAL: a count-based check passes the clustered record, the coverage rule does not", () => {
  const clustered = BEHAVIOURAL_BAD.measurements.find((m) => m.id === "M-902");
  assert.equal(
    clustered.behavioural.sampleFrames.length,
    10,
    "ten frames — a count test is satisfied",
  );
  const problems = recordProblems(clustered, 0).join("\n");
  assert.doesNotMatch(
    problems,
    /disagrees with/,
    "the declared arithmetic is internally consistent",
  );
  assert.doesNotMatch(
    problems,
    /must list its `sampleFrames`/,
    "and it is emphatically multi-frame",
  );
  assert.match(problems, /0\.18 of one period, where 2 are required/);
  // And the fps arithmetic refuses it a second, independent way, off a field every record has.
  assert.match(problems, /undetectable at this frame rate by construction/);
});

// THE MIGRATION GUARANTEE, asserted rather than promised: the field is additive, so an existing
// record still validates untouched. The single-frame layout measurement at the centre of the
// original defect is LEGITIMATE as a measurement and must NOT be refused.
test("BEHAVIOURAL: a record with no `behavioural` field is unconstrained", () => {
  const oneFrame = {
    id: "M-021",
    what: "actuator muzzle centre x offset from frame centre",
    value: 0,
    unit: "px",
    kind: "layout",
    resolution: "720x1558",
    aspect: 2.164,
    citation: {
      clip: "clip-01",
      frame: "clip-01__native29p6__f_00300.png",
      extraction: "clip-01@native/29.629fps/720x1558",
      fps: 29.629,
    },
    sourceRegion: { x: 220, y: 1270, w: 280, h: 288, of: "the actuator muzzle ring" },
    confidence: "high",
    evidenceImage: "evidence/M-021.png",
  };
  assert.deepEqual(recordProblems(oneFrame, 0), []);
});

const beh = (over = {}) => ({
  ...BEHAVIOURAL_GOOD.measurements[0],
  id: "M-950",
  behavioural: {
    ...BEHAVIOURAL_GOOD.measurements[0].behavioural,
    timescaleFrom: "measured off the emission flashes",
    ...over,
  },
});

test('BEHAVIOURAL: timescaleBasis is an enum, and "measured" must say where', () => {
  assert.match(
    recordProblems(beh({ timescaleBasis: "eyeballed" }), 0).join("\n"),
    /must be one of measured \| assumed/,
  );
  assert.match(
    recordProblems(beh({ timescaleFrom: undefined }), 0).join("\n"),
    /"assumed" wearing the better word/,
  );
  // `assumed` owes no pointer — it is honest about having none. It pays in confidence instead.
  const assumed = {
    ...beh({ timescaleBasis: "assumed", timescaleFrom: undefined }),
    confidence: "medium",
  };
  assert.deepEqual(recordProblems(assumed, 0), []);
  assert.match(
    recordProblems({ ...assumed, confidence: "high" }, 0).join("\n"),
    /cannot be established at high confidence/,
  );
});

test("BEHAVIOURAL: a timescaleFrom naming a measurement id must name one that EXISTS", () => {
  const v = measurementsVerdict({
    schemaVersion: 2,
    measurements: [beh({ timescaleFrom: "M-911" })],
  });
  assert.match(v.problems.join("\n"), /cites M-911, which is not in this record/);
  assert.deepEqual(
    measurementsVerdict(BEHAVIOURAL_GOOD).problems,
    [],
    "and resolves when the record is there",
  );
});

test("BEHAVIOURAL: a state cannot outlast the cycle containing it, and frames must not repeat", () => {
  assert.match(
    recordProblems(beh({ eventTimescaleMs: 5000 }), 0).join("\n"),
    /exceeds cycleTimescaleMs/,
  );
  assert.match(
    recordProblems(beh({ sampleFrames: ["f_00100", "f_00100", "f_00300"] }), 0).join("\n"),
    /repeats a frame/,
  );
});

test("BEHAVIOURAL: the two timescales and the sample window must all be present and positive", () => {
  for (const [over, re] of [
    [{ eventTimescaleMs: 0 }, /eventTimescaleMs` must be a positive number/],
    [{ cycleTimescaleMs: undefined }, /cycleTimescaleMs` must be a positive number/],
    [{ spanMs: undefined }, /spanMs` must be a positive number/],
    [{ intervalMs: "fast" }, /intervalMs` must be a positive number/],
    [{ claim: "  " }, /must state the `claim`/],
  ])
    assert.match(recordProblems(beh(over), 0).join("\n"), re);
  assert.match(
    recordProblems({ ...beh(), behavioural: [] }, 0).join("\n"),
    /`behavioural` must be an object/,
  );
});

test("BEHAVIOURAL: sampling more slowly than the state being distinguished is refused", () => {
  // 220 samples, a wide window, and a 2-second gap between them: adequate by every other measure and
  // blind to a 1.5 s hold.
  const p = recordProblems(
    beh({ intervalMs: 2000, spanMs: 438000, eventTimescaleMs: 1500 }),
    0,
  ).join("\n");
  assert.match(p, /steps over the very thing being claimed about/);
});

// ── the shading claim: an ENABLING SCHEMA, and it says so ───────────────────
// WHAT THESE TESTS DO AND DO NOT DEMONSTRATE, stated first because overclaiming here would be the
// defect the whole rule exists against. They demonstrate that a lighting claim must be citable,
// arithmetically self-consistent, and — when it asserts DYNAMICS — routed through the sampling
// machinery. They do NOT demonstrate detection of a shading defect: nothing here reads a pixel. On
// the R&D run this was ported from, a stack rendered 3.94x too dark and the independent verification
// concluded no cheap check could have caught it, because the failing quantity had never been
// extracted. The protocol makes the question askable; it does not detect the defect.
const shadingFixture = (name) =>
  JSON.parse(
    readFileSync(new URL(`./__fixtures__/shading-claims/${name}.json`, import.meta.url), "utf8"),
  );
const SHADING_BAD = shadingFixture("bad");
const SHADING_GOOD = shadingFixture("good");

test("SHADING S1: a shading-DYNAMICS claim from a single frame is refused", () => {
  // The load-bearing rule, and the whole reason this is a schema rather than a `shadingNotes` box. A
  // still cannot distinguish a moving occlusion from a painted one, so a record asserting real-time
  // or baked must go through the behavioural machinery — which then refuses one frame.
  const v = measurementsVerdict(SHADING_BAD);
  assert.equal(v.ok, false);
  const p = forId(v, "M-920").join("\n");
  assert.match(p, /a shading-dynamics claim must also declare `behavioural`/);
  assert.match(p, /a still cannot distinguish a moving occlusion from a painted one/);
});

test("SHADING S2: the clustered-frames shape is refused by the EXISTING behavioural rule", () => {
  // Reuse, not reinvention. Nothing in shadingProblems() counts frames or measures a window; the
  // span-coverage rule does the work, unchanged, on a shading record.
  const clustered = SHADING_BAD.measurements.find((m) => m.id === "M-921");
  assert.equal(
    clustered.behavioural.sampleFrames.length,
    8,
    "eight frames — a count test is satisfied",
  );
  const p = recordProblems(clustered, 0).join("\n");
  assert.match(p, /0\.08 of one period, where 2 are required/);
  assert.doesNotMatch(p, /disagrees with/, "its declared arithmetic is internally consistent");
});

test("SHADING S3: real-time asserted with no evidence that anything moved is refused", () => {
  const perfect = SHADING_BAD.measurements.find((m) => m.id === "M-922");
  const p = recordProblems(perfect, 0).join("\n");
  // The sampling is impeccable — that is the point. A perfectly sampled photograph of a stationary
  // object under a painted shadow produces exactly these numbers.
  assert.doesNotMatch(p, /of one period, where 2 are required/);
  assert.doesNotMatch(p, /CLUSTERED|leave a .* gap/);
  assert.match(p, /`shading\.motionFrom` must cite the measurement id\(s\)/);
  assert.match(p, /the claim with its own premise missing/);
});

test("SHADING: motion evidence must EXIST and cover the same window of the same clip", () => {
  const v = measurementsVerdict(SHADING_BAD);
  // A real, well-formed motion record, fourteen seconds away from the shading samples.
  assert.match(forId(v, "M-926").join("\n"), /shares no frame with it/);
  assert.match(forId(v, "M-926").join("\n"), /these windows do not overlap at all/);
  // and a pointer at nothing is caught the way a bad `timescaleFrom` is
  const good932 = SHADING_GOOD.measurements.find((m) => m.id === "M-932");
  const dangling = {
    ...good932,
    id: "M-940",
    shading: { ...good932.shading, motionFrom: "M-999" },
  };
  const w = measurementsVerdict({ schemaVersion: 2, measurements: [dangling] });
  assert.match(joined(w), /shading\.motionFrom cites M-999, which is not in this record/);
});

test("SHADING: the declared ratio must divide out of the levels declared beside it", () => {
  const s4 = forId(measurementsVerdict(SHADING_BAD), "M-923").join("\n");
  assert.match(s4, /shading\.ratio 1\.02 disagrees with its own levels/);
  assert.match(s4, /lit-face 182 \/ shadowed-face 99 = 1\.838/);
});

test("SHADING: the PROTOCOL owns the method — the author may not pick it or rename its parts", () => {
  const v = measurementsVerdict(SHADING_BAD);
  // An invented protocol is the prose field coming back in through the schema.
  const s7 = forId(v, "M-928").join("\n");
  assert.match(s7, /`shading\.protocol` must be one of face-ratio-v1/);
  assert.match(s7, /a prose field wearing a schema/);
  // Renaming a level is how a ratio gets made to fit; and unrecomputed numbers are capped.
  const s5 = forId(v, "M-924").join("\n");
  assert.match(s5, /shading\.levels\[0\]\.of is "bright bit" .* names this level "lit-face"/);
  assert.match(s5, /shading\.levels\[1\]\.of is "dark bit" .* names this level "shadowed-face"/);
  assert.match(s5, /provenance:"author-reported" .* cannot be established at high confidence/);
});

test("SHADING: every record in the frozen BAD corpus is refused, and each names its own defect", () => {
  const v = measurementsVerdict(SHADING_BAD);
  assert.equal(v.ok, false);
  for (const m of SHADING_BAD.measurements.filter((r) => r._defect))
    assert.ok(forId(v, m.id).length > 0, `${m.id} (${m._defect.slice(0, 40)}…) was NOT refused`);
  // The supporting records are well-formed on purpose — a defect must be attributable to its own
  // shading record, never to a broken pointer.
  for (const id of ["M-925", "M-927"]) assert.deepEqual(forId(v, id), []);
});

test("SHADING: the frozen GOOD corpus validates clean — the check refuses EVIDENCE, not shading", () => {
  const v = measurementsVerdict(SHADING_GOOD);
  assert.deepEqual(v.problems, []);
  assert.equal(v.ok, true);
  assert.equal(v.counts.shading, 3);
  // The one that matters most: an honest single-frame shading record is LEGITIMATE. One frame
  // settles that the geometry is lit (1.84x between two faces of one object); what it cannot settle
  // is where that came from, so `dynamics` is `undetermined` and nothing forces `behavioural`.
  const still = SHADING_GOOD.measurements.find((m) => m.id === "M-930");
  assert.equal(still.behavioural, undefined);
  assert.equal(still.shading.dynamics, "undetermined");
  assert.deepEqual(recordProblems(still, 0), []);
  // ...and `baked` is a first-class finding costing exactly as much evidence as `real-time`, so the
  // cheap answer is not also the unevidenced one.
  const baked = SHADING_GOOD.measurements.find((m) => m.id === "M-933");
  assert.equal(baked.shading.dynamics, "baked");
  assert.ok(baked.shading.motionFrom, "a baked verdict must still show the subject moved");
});

test("SHADING: a cross-frame protocol may not decline to state its conclusion", () => {
  const base932 = SHADING_GOOD.measurements.find((m) => m.id === "M-932");
  const hedged = { ...base932, shading: { ...base932.shading, dynamics: "undetermined" } };
  assert.match(
    recordProblems(hedged, 0).join("\n"),
    /it spans frames by construction, so it must state `shading.dynamics`/,
  );
  const absent = { ...base932, shading: { ...base932.shading, dynamics: undefined } };
  assert.match(recordProblems(absent, 0).join("\n"), /must state `shading.dynamics`/);
});

// THE MIGRATION GUARANTEE, asserted rather than promised — the same shape the behavioural field
// landed with. `shading` is additive and optional: a record that does not declare it is
// unconstrained by any of this.
test("SHADING: a record with no `shading` field is completely unconstrained by it", () => {
  const plain = base({ instrument: TRAY });
  assert.deepEqual(recordProblems(plain, 0), []);
  const v = measurementsVerdict({ schemaVersion: 2, measurements: [plain] });
  assert.equal(v.ok, true);
  assert.equal(v.counts.shading, 0);
  // and the behavioural corpus, which declares no shading anywhere, is untouched
  assert.deepEqual(measurementsVerdict(BEHAVIOURAL_GOOD).problems, []);
});

// KNOWN UNFIXED, stated where it is decided rather than in a report: nothing here can detect an
// author who measures a stack, concludes "it looks shaded", and never declares the field. Prose
// detection of behavioural language was tried on the source ledger and returned two hits, both false
// positives; there is no reason to expect better for shading vocabulary, and a scanner that grepped
// `what` for "shadow" would fire on every cast-shadow LAYOUT measurement already in the record. So
// this refuses an inadequately evidenced DECLARED shading claim and nothing else.
test("KNOWN UNFIXED: a shading conclusion that never declares the field passes cleanly", () => {
  const undeclared = base({
    id: "M-960",
    what: "stack piece front face luminance",
    value: 182,
    kind: "colour",
    notes: "the faces read as clearly lit and the shading updates in real time as pieces tumble",
  });
  assert.deepEqual(
    recordProblems(undeclared, 0),
    [],
    "no field declared, so nothing constrains it",
  );
});

// ── THE INFORMED ATTACKS ────────────────────────────────────────────────────
// `bad.json` encodes the NAIVE defeats — the shapes an author falls into by accident, written by the
// same hands that wrote the checks. `bad-informed.json` holds the shapes an adversary reaches for
// once it has READ the checker: an external adversarial review of behaviouralProblems() and
// shadingProblems() produced every record in it, and all of them were verified PASSING against the
// code as it then stood. They are strictly better tests, and demonstrating each check FIRING on
// them is what these tests are.
const INFORMED = behFixture("bad-informed");
const informed = (id) => INFORMED.measurements.find((m) => m.id === id);
const v2 = (...records) => measurementsVerdict({ schemaVersion: 2, measurements: records });

test("INFORMED: every _defect record in the frozen corpus is refused, by the rule it names", () => {
  const v = measurementsVerdict(INFORMED);
  assert.equal(v.ok, false);
  for (const m of INFORMED.measurements.filter((r) => r._defect))
    assert.ok(forId(v, m.id).length > 0, `${m.id} (${m._kills}) was NOT refused`);
  // The supporting record is well-formed on purpose: a defect must be attributable to the record
  // that carries it, never to a broken pointer somewhere else in the file.
  assert.deepEqual(forId(v, "M-981"), []);
});

// THE ACCEPTANCE TEST. Everything else here is a rule; this is the question the rules were written
// to answer. M-990 is the original defect verbatim — ten pixel-identical frames that became "it
// never moves" at HIGH confidence — presented with NOTHING malformed: complete citation, evidence
// image, ten multi-frame samples, and declared span, interval and count that multiply correctly
// against the real frames. It defeated the two-cycle rule simply by DECLARING both timescales as
// 150 ms, so a real 303.756 ms hold reads as 2.025 cycles.
test("INFORMED: the clustered record with plausibly-declared timescales is REFUSED", () => {
  const rec = informed("M-990");
  assert.equal(rec.behavioural.sampleFrames.length, 10);
  assert.equal(rec.confidence, "high");
  const v = v2(rec);
  assert.equal(v.ok, false, "the honest-looking record must not validate");
  assert.match(v.problems.join("\n"), /behavioural\.timescaleFrom cites M-990 — its OWN id/);
  // ...and it is refused ONLY there. Every arithmetic and coverage rule passes it, which is the
  // measure of how little the declared timescales constrain.
  assert.equal(v.problems.length, 1);
});

// AND THE HONEST STATEMENT OF WHAT THAT COST — the paragraph in reference-measurements.mjs's
// KNOWN UNFIXED block, asserted rather than asserted-about. The refusal above is a refusal of the
// SPELLING, not of the evidence: change `timescaleFrom: "M-990"` to a sentence and the identical
// record passes at high confidence. It is the CENTRAL rule of the field rather than its ceiling,
// which is why it is frozen here instead of left as prose.
test("KNOWN UNFIXED: the same clustered record with a PROSE timescaleFrom still passes", () => {
  const prose = informed("M-993");
  assert.deepEqual(
    prose.behavioural.sampleFrames,
    informed("M-990").behavioural.sampleFrames,
    "same ten frames",
  );
  assert.equal(prose.behavioural.eventTimescaleMs, 150);
  assert.equal(prose.behavioural.cycleTimescaleMs, 150);
  assert.deepEqual(
    v2(prose).problems,
    [],
    "both timescales are author-declared with no independent lower bound: 303.76/150 = 2.025 cycles",
  );
  // The fix is `eventTimescaleFrom`/`cycleTimescaleFrom` citing DISTINCT, non-self, scalar
  // kind:"timing" records with convertible units, and COMPUTING the effective timescales from them
  // rather than trusting the declared numbers. That is a migration, not a tightening: it would break
  // honest first-pass work, and `assumed` has to stay fillable at low/medium authority.
});

test("INFORMED: a non-numeric fps does not weaken the frame arithmetic, it turns it OFF", () => {
  const p = recordProblems(informed("M-991"), 0).join("\n");
  assert.match(p, /citation\.fps is "29\.629" — fps must be a positive finite NUMBER/);
  assert.match(p, /does not weaken those checks, it turns them off/);
});

test("INFORMED: one unreadable frame name fails its own record, not the whole array's checking", () => {
  const p = recordProblems(informed("M-992"), 0).join("\n");
  assert.match(p, /carries 1 entry with no readable f_#### frame index/);
  assert.match(p, /clip-01__native29p6__frame_00309\.png/);
});

test("INFORMED: two spellings of one frame are one observation, and a zero span is proof", () => {
  const p = recordProblems(informed("M-994"), 0).join("\n");
  assert.match(p, /repeats a frame/);
  assert.match(p, /all resolve to ONE source frame \(f_300\)/);
  assert.match(p, /n = 1 with a bigger number written on it/);
});

test("INFORMED: the two 5% tolerances no longer chain — the interval meets the frames directly", () => {
  const p = recordProblems(informed("M-995"), 0).join("\n");
  assert.match(p, /intervalMs 110 disagrees with the cited frames/);
  assert.match(p, /mean interval of 100\.0 ms/);
  // Both of the OLD comparisons still pass it — that is precisely why a third one was needed.
  assert.doesNotMatch(p, /spanMs 1045\.1 disagrees/);
});

test("INFORMED: a comparison that overflows to NaN is disagreement, not agreement", () => {
  const p = recordProblems(informed("M-996"), 0).join("\n");
  assert.match(p, /spanMs 3000 disagrees with intervalMs 1e\+308/);
});

test("INFORMED: a record may not be its own timescale source or its own motion evidence", () => {
  const p = v2(informed("M-970")).problems.join("\n");
  assert.match(p, /behavioural\.timescaleFrom cites M-970 — its OWN id/);
  assert.match(p, /shading\.motionFrom cites M-970 — its OWN id/);
  // The self-citation used to satisfy the STRONGEST check here: a record's window always overlaps
  // its own window perfectly, so the premise was "established" by the claim asserting it.
  assert.match(p, /overlaps its own window perfectly and has proved nothing/);
});

test("INFORMED: prose in motionFrom skips the cross-record checks rather than weakening them", () => {
  const p = recordProblems(informed("M-980"), 0).join("\n");
  assert.match(p, /`shading\.motionFrom` is prose .* and names no measurement id/);
  assert.match(p, /does not weaken those checks, it skips them/);
  assert.match(p, /carries 2 entries with no readable f_#### frame index/);
});

test("INFORMED: one frame is not motion, and a touching endpoint is not an overlap", () => {
  const p = forId(v2(informed("M-981"), informed("M-982")), "M-982").join("\n");
  assert.match(p, /its motion evidence M-981 covers a single frame \(f_2\)/);
  assert.match(p, /a still cannot establish that anything moved/);
  // The old test was `theirs.max < mine.min || theirs.min > mine.max`, satisfied by sharing exactly
  // one frame — so a fly-by measured at the last instant of the shading window counted as motion
  // DURING it. Give M-981 a second frame inside the window and the overlap rule takes over.
  const twoFrame = {
    ...informed("M-981"),
    behavioural: {
      claim: "the subject crosses the frame",
      samplingModel: "continuous",
      eventTimescaleMs: 1000,
      cycleTimescaleMs: 1000,
      timescaleBasis: "assumed",
      sampleFrames: [2, 4],
      spanMs: 2000,
      intervalMs: 2000,
    },
  };
  const w = forId(v2(twoFrame, informed("M-982")), "M-982").join("\n");
  assert.match(w, /shares only one frame with it/);
  assert.match(w, /a single touching frame is an instant, not an interval/);
});

test("INFORMED: the confidence caps compare the meaning, not the spelling", () => {
  assert.match(
    recordProblems(informed("M-983"), 0).join("\n"),
    /confidence:"high" on a shading record whose levels are provenance:"author-reported"/,
  );
  // "medium-high" is a real spelling in the wild and is deliberately NOT high.
  const mh = { ...informed("M-983"), confidence: "medium-high" };
  assert.doesNotMatch(recordProblems(mh, 0).join("\n"), /cannot be established at high confidence/);
  // ...and the behavioural cap normalises the same way.
  assert.match(
    recordProblems(
      { ...beh({ timescaleBasis: "assumed", timescaleFrom: undefined }), confidence: "High" },
      0,
    ).join("\n"),
    /cannot be established at high confidence/,
  );
});

test("INFORMED: a shading ratio that overflows its own levels is refused, not skipped", () => {
  assert.match(
    recordProblems(informed("M-984"), 0).join("\n"),
    /is Infinity — not a finite positive luminance ratio/,
  );
});

// THE DIAGNOSTIC FIX, which is not a defeat but made every defeat harder to see. The short-sample
// error used to `return`, suppressing span, interval, arithmetic, frame, gap, coverage and
// resolution reporting for exactly the records in the worst shape.
test("INFORMED: a one-frame record reports its OTHER defects too, instead of stopping", () => {
  const p = recordProblems(
    {
      ...base({ id: "M-998", kind: "count", instrument: TRAY }),
      behavioural: {
        claim: "the part never re-aims",
        samplingModel: "continuous",
        eventTimescaleMs: 1500,
        cycleTimescaleMs: 1500,
        timescaleBasis: "measured",
        timescaleFrom: "read from the clip",
        sampleFrames: ["clip1__f_00300.png"],
        spanMs: -500,
        intervalMs: "slow",
      },
    },
    0,
  ).join("\n");
  assert.match(p, /must list its `sampleFrames`/);
  assert.match(p, /`behavioural\.spanMs` must be a positive number/);
  assert.match(p, /`behavioural\.intervalMs` must be a positive number/);
});

test("INFORMED: the fixes add no new requirement — the good corpora still validate clean", () => {
  assert.deepEqual(measurementsVerdict(BEHAVIOURAL_GOOD).problems, []);
  assert.deepEqual(measurementsVerdict(SHADING_GOOD).problems, []);
});

// ── the four new rules join the EXISTING mechanism, and the banner says so ──
// Not a second enforcement constant and not a second ramp: they are in `RETROACTIVE_RULES` beside
// temporal/ratio/bound/instrument, they resolve through the same `ruleState`, and they each own a
// `RULE_REACH` predicate so a ledger that declares none of them reports NOT EXERCISED rather than a
// clean PASS over nothing.
test("REACH: the four Wave-3b rules are reported with a denominator, and zero reach does not block", () => {
  for (const rule of ["behavioural", "shading", "visualReference", "animation"]) {
    assert.ok(RULE_REACH[rule], `${rule} must declare what it reaches`);
    assert.ok(RETROACTIVE_RULES.has(rule), `${rule} must ramp on the ledger's own schemaVersion`);
    assert.equal(ruleState({ schemaVersion: 1 }, rule), "audit");
    assert.equal(ruleState({ schemaVersion: ENFORCING_SCHEMA }, rule), "on");
  }
  // A ledger of plain records exercises none of the four and must not be blocked by any of them.
  const v = measurementsVerdict({ schemaVersion: 2, measurements: [base({ instrument: TRAY })] });
  assert.equal(v.ok, true, joined(v));
  const line = reachLine(v);
  for (const rule of ["behavioural", "shading", "visualReference", "animation"])
    assert.match(line, new RegExp(`${rule} 0 of 1 \\(NOT EXERCISED\\)`), line);
  // And a ledger that DOES declare them reports the reach as a number rather than a silence.
  assert.match(reachLine(measurementsVerdict(SHADING_GOOD)), /shading 3 of 4/);
  assert.match(reachLine(measurementsVerdict(BEHAVIOURAL_GOOD)), /behavioural 2 of 3/);
});

test("RAMP: a v1 ledger REPORTS every Wave-3b finding and refuses nothing", () => {
  // The same frozen corpus, one field different. The findings do not disappear — they move to
  // `audits`, which is what makes an audit-state rule incapable of being a vacuous pass.
  const v1 = measurementsVerdict({ ...SHADING_BAD, schemaVersion: 1 });
  assert.equal(v1.ok, true, "a v1 ledger is not retro-blocked by a rule written after it");
  assert.ok(v1.audits.length > 0, "and it is not silent either");
  const enforced = measurementsVerdict(SHADING_BAD);
  assert.equal(enforced.ok, false);
  assert.deepEqual(
    v1.audits.length,
    enforced.problems.length,
    "audit and enforce must find the SAME things — only the sink differs",
  );
  // The cross-record half ramps with the per-record half, or a v1 ledger would be refused by the
  // half of the shading rule that happens to live in `measurementsVerdict`.
  const selfCite = measurementsVerdict({ schemaVersion: 1, measurements: [informed("M-970")] });
  assert.equal(selfCite.ok, true);
  assert.match(selfCite.audits.join("\n"), /shading\.motionFrom cites M-970 — its OWN id/);
  assert.match(selfCite.audits.join("\n"), /behavioural\.timescaleFrom cites M-970 — its OWN id/);
});
