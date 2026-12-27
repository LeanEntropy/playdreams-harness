import assert from "node:assert/strict";
import { test } from "node:test";
import {
  absenceRateProblems,
  absenceVerdict,
  asksForAShot,
  citationProblems,
  DISPOSITIONS,
  LIMIT_KINDS,
  TEMPLATE,
} from "./reference-absence.mjs";

// THE BAD CORPUS, frozen in the shape the first footage-derived run actually left it:
// a screen inventory with a bare `f_####` citation, five coverage-limited questions
// nobody had asked for footage on, an absence claim with no rate on it, and an element
// family with no coverage argument at all. Every rule below is demonstrated FIRING on
// this document and PASSING on the fixed one — a check never seen to fail is not a check.
const BAD = {
  schemaVersion: 1,
  sweepFps: null,
  extraction: null,
  screens: [
    { id: "gameplay", citation: { clip: "clip1", frame: 40 }, note: "the title screen is absent" },
  ],
  gaps: [
    {
      id: "tray-capacity",
      question: "how many slots does the holding row have?",
      limitKind: "coverage",
      remedy: "film the limiting resource hitting its limit",
      disposition: "open",
    },
    {
      id: "world-scale",
      question: "how big is a metre?",
      limitKind: "observability",
      remedy: "film a shot containing a door",
      disposition: "open",
    },
    { id: "combo-window", question: "how long is the combo window?" },
  ],
  families: [{ id: "tile-face" }],
};

const GOOD = {
  schemaVersion: 1,
  sweepFps: 30,
  extraction: "clip1-native-30fps",
  screens: [
    {
      id: "gameplay",
      citation: { clip: "clip1", frame: 2661, extraction: "clip1-native-30fps", fps: 30 },
      note: "no title screen at 30 fps over the native-rate extraction",
    },
  ],
  gaps: [
    {
      id: "tray-capacity",
      question: "how many slots does the holding row have?",
      limitKind: "coverage",
      remedy: "film the limiting resource hitting its limit and what the game does next",
      disposition: "supplied",
    },
    {
      id: "world-scale",
      question: "how big is a metre?",
      limitKind: "observability",
      remedy: "declare the anchor as [assumed] with its consequence, or research a cited source",
      disposition: "declined-by-user",
    },
  ],
  families: [
    {
      id: "tile-face",
      coverageArgument: {
        rule: "a tile must be uncovered to be tapped",
        dischargingEvent: "a completed level means every tile was tapped",
        citation: { clip: "clip1", frame: 2661, extraction: "clip1-native-30fps", fps: 30 },
      },
    },
  ],
};

const joined = (v) => v.problems.join("\n");

test("the frozen bad absence list FAILS, and names each defect", () => {
  const v = absenceVerdict(BAD);
  assert.equal(v.ok, false);
  const p = joined(v);
  assert.match(p, /sweepFps is not recorded/);
  assert.match(p, /extraction is not recorded/);
  assert.match(p, /missing "extraction"/, "a bare f_#### citation must fail");
  assert.match(p, /missing "fps"/);
  assert.match(p, /absence without a rate qualifier/);
  assert.match(p, /OBSERVABILITY-limited gap must NOT carry a shot request/);
  // The open coverage gap is a BLOCKER, not a schema problem — the document is
  // well-formed and production still may not start.
  assert.equal(v.productionMayStart, false);
  assert.match(v.blockers.join("\n"), /coverage gap "tray-capacity" is open/);
  assert.match(p, /limitKind must be one of/, "a gap with no limitKind must fail");
  assert.match(p, /neither a coverageArgument NOR an explicit noArgument/);
});

test("the fixed absence list PASSES and permits production to start", () => {
  const v = absenceVerdict(GOOD);
  assert.deepEqual(v.problems, []);
  assert.deepEqual(v.blockers, []);
  assert.equal(v.ok, true);
  assert.equal(v.productionMayStart, true);
  assert.equal(v.counts.coverageArguments, 1);
  assert.equal(v.counts.byLimitKind.coverage, 1);
  assert.equal(v.counts.byLimitKind.observability, 1);
  // The observability gap was DECLINED, not supplied — so completeness stays false
  // even though production may start. The two states are independent.
  assert.equal(v.mayClaimComplete, false);
});

// ── productionMayStart vs mayClaimComplete (2026-08-11) ──────────────────────
// The first version blocked only `disposition: "open"`, so `requested` unlocked
// production — asking for a clip and building anyway, which is the original failure
// with an extra step.

test("ASKING IS NOT ANSWERING — `requested` does not permit production to start", () => {
  const doc = structuredClone(GOOD);
  doc.gaps[0].disposition = "requested";
  const v = absenceVerdict(doc);
  assert.deepEqual(v.problems, [], "the document is still well-formed");
  assert.equal(v.ok, true);
  assert.equal(v.productionMayStart, false, "but production may not start");
  assert.match(v.blockers.join("\n"), /ASKING IS NOT ANSWERING/);
  assert.equal(v.counts.unresolvedCoverage, 1);
});

test("a decline permits production ONLY with a recorded scope reduction", () => {
  for (const disposition of ["declined-by-user", "no-further-footage-possible"]) {
    const doc = structuredClone(GOOD);
    doc.gaps[0].disposition = disposition;
    assert.equal(absenceVerdict(doc).productionMayStart, false, `${disposition} alone`);
    assert.match(absenceVerdict(doc).blockers.join("\n"), /scopeReduction/);
    doc.gaps[0].scopeReduction = "dropping the full-tray loss state and its HUD warning";
    const v = absenceVerdict(doc);
    assert.equal(v.productionMayStart, true, `${disposition} + scopeReduction`);
    assert.equal(v.counts.scopeReductions, 1);
    assert.equal(v.mayClaimComplete, false, "a scoped-down build still cannot claim completeness");
  }
});

test("only SUPPLIED footage lets a project claim completeness", () => {
  const doc = structuredClone(GOOD);
  doc.gaps = [{ ...doc.gaps[0], disposition: "supplied" }];
  const v = absenceVerdict(doc);
  assert.equal(v.productionMayStart, true);
  assert.equal(v.mayClaimComplete, true);
});

test("a coverage gap is load-bearing by DEFAULT, and opting out carries its reason", () => {
  const doc = structuredClone(GOOD);
  doc.gaps[0].disposition = "open";
  doc.gaps[0].loadBearing = false;
  const bare = absenceVerdict(doc);
  assert.equal(bare.ok, false, "loadBearing:false with no reason is a schema problem");
  assert.match(joined(bare), /notLoadBearingBecause/);
  doc.gaps[0].notLoadBearingBecause = "cosmetic only — no rule depends on it";
  const v = absenceVerdict(doc);
  assert.equal(v.productionMayStart, true);
  assert.equal(v.counts.unresolvedCoverage, 0);
});

// C3 — assert the ENUMERATION before the property. Without this the per-item rules
// below pass vacuously on an empty document, which is exactly how four instruments in
// the first build reported success while measuring less than they claimed.
test("an EMPTY document fails on the enumeration, not silently on nothing", () => {
  const v = absenceVerdict({
    schemaVersion: 1,
    sweepFps: 30,
    extraction: "x",
    screens: [],
    families: [],
    gaps: [],
  });
  assert.equal(v.ok, false);
  assert.match(joined(v), /screens\[\] is empty/);
  assert.match(joined(v), /families\[\] is empty/);
});

test("an ABSENT absence list is blocked, never all-clear", () => {
  for (const bad of [null, undefined, 7, "x"]) {
    const v = absenceVerdict(bad);
    assert.equal(v.ok, false);
    assert.match(joined(v), /production may not start without one/);
  }
});

test("a family may record that NO coverage argument exists — that is a fact, not a pass", () => {
  const doc = structuredClone(GOOD);
  doc.families = [
    { id: "boss-portrait", noArgument: "nothing in the rules forces the boss on camera" },
  ];
  const v = absenceVerdict(doc);
  assert.equal(v.ok, true);
  assert.equal(v.counts.familiesWithoutArgument, 1);
  assert.equal(v.counts.coverageArguments, 0);
  // Both at once is a contradiction, not a belt-and-braces.
  doc.families = [
    { id: "x", noArgument: "none", coverageArgument: GOOD.families[0].coverageArgument },
  ];
  assert.match(joined(absenceVerdict(doc)), /has BOTH a coverageArgument and a noArgument/);
});

test("with no further footage obtainable, coverage gaps are reported PERMANENT", () => {
  const v = absenceVerdict(GOOD, { footageObtainable: false });
  assert.equal(v.ok, true, "it is a note, not a new failure");
  assert.match(v.notes.join("\n"), /PERMANENT/);
  assert.match(v.notes.join("\n"), /mayClaimComplete stays false/);
  assert.deepEqual(absenceVerdict(GOOD).notes, [], "and it is silent when footage IS obtainable");
});

test("the citation contract demands all four parts", () => {
  assert.deepEqual(citationProblems({ clip: "c", frame: 1, extraction: "e", fps: 30 }, "w"), []);
  for (const k of ["clip", "frame", "extraction", "fps"]) {
    const c = { clip: "c", frame: 1, extraction: "e", fps: 30 };
    delete c[k];
    assert.match(citationProblems(c, "w").join(""), new RegExp(`missing "${k}"`));
  }
  assert.match(citationProblems(null, "w").join(""), /no frame citation/);
});

test("an absence claim carrying its rate passes; the same claim without one does not", () => {
  assert.deepEqual(absenceRateProblems("no pause button at 30 fps", "w"), []);
  assert.deepEqual(absenceRateProblems("never appears in the native-rate sweep", "w"), []);
  assert.equal(absenceRateProblems("the pause button never appears", "w").length, 1);
  assert.deepEqual(
    absenceRateProblems("the pause button is on the HUD", "w"),
    [],
    "no absence claim, no rule",
  );
  assert.deepEqual(absenceRateProblems(undefined, "w"), []);
});

test("the enums are the ones the method names, and the template is valid JSON shape", () => {
  assert.deepEqual(LIMIT_KINDS, ["resolution", "coverage", "unfilmed", "observability"]);
  assert.ok(DISPOSITIONS.includes("no-further-footage-possible"));
  assert.equal(TEMPLATE.schemaVersion, 1);
  // The template is deliberately INVALID until filled — an unedited template must
  // never pass, or the gate becomes a formality somebody satisfies by copying a file.
  assert.equal(absenceVerdict(TEMPLATE).ok, false);
});

// A remedy that CITES the clip it looked at was matched by the bare `clips?` ban, so the
// citation contract and the shot-request ban contradicted each other and remedies were rewritten
// to dodge a check that was firing on the wrong half of the sentence.
test("asksForAShot ignores clip IDENTIFIERS and still catches the request", () => {
  for (const cited of [
    "no cue in clip-01 settles this; declare the anchor as [assumed]",
    "clip 2 shows the whole board and still does not answer it — research a cited source",
    "reviewed clips-03a and clip_04; nothing at any length resolves it",
  ])
    assert.equal(asksForAShot(cited), false, `naming where you looked is evidence: ${cited}`);
  for (const asking of [
    "film a shot containing a door",
    "re-film the level from a higher angle",
    "record another clip of the same board",
    "ask for a new clip",
    "needs one more shot of the tray filling",
  ])
    assert.equal(asksForAShot(asking), true, `this is a shot request: ${asking}`);
});

test("an observability gap whose remedy only CITES a clip is not flagged as a shot request", () => {
  const doc = JSON.parse(JSON.stringify(GOOD));
  const gap = doc.gaps.find((g) => g.limitKind === "observability");
  gap.remedy = "nothing in clip-01 at any length settles this — declare the anchor as [assumed]";
  const v = absenceVerdict(doc, { productionStarted: false });
  assert.deepEqual(
    v.problems.filter((p) => /must NOT carry a shot request/.test(p)),
    [],
    "the citation contract requires the clip id; the ban must not fire on it",
  );
  gap.remedy = "film a wider shot of the board";
  const asking = absenceVerdict(doc, { productionStarted: false });
  assert.equal(
    asking.problems.some((p) => /must NOT carry a shot request/.test(p)),
    true,
    "an actual request still fires",
  );
});
