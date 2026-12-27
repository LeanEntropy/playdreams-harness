// @policy-exempt: unit test of reference provenance
// reference-provenance.test — THE RECALL HALF of the visual-reference state.
//
// THE STANDARD THIS FILE HOLDS ITSELF TO. A check that has only ever been run against the shape it
// was written for proves nothing: it was written to pass. So every rule here is demonstrated
// FIRING on a record that reaches it, and the corpus is frozen on disk rather than built inline,
// where the next edit can quietly relax it.
//
// AND THE "FIRED BEFORE" HALF IS DEMONSTRABLE HERE IN A WAY IT USUALLY IS NOT. These records did not
// merely fail to be caught by an older, weaker rule — they were LEGAL. `visualReference` and
// `animation` were not fields, so a record carrying them was a record with two keys nobody read, and
// a win screen's confetti was built from a feature checklist and reported clean. The first test
// asserts exactly that: strip the new fields and the whole bad corpus validates, which is the state
// of the world this change ends.
//
// THE SCOPED PORT IS NOW COMPLETE. Two waves landed this file. The recall layer in
// reference-provenance.mjs (what the design names that no measurement measures) came first; the
// per-record RULES in reference-measurements.mjs that refuse a laundered `visualReference` state or
// an under-partitioned `animation` block were held back, BY NAME, because they travel as one unit
// with `behavioural` and the shading protocol — `animationProblems` hard-requires `behavioural` AND
// `visualReference` as siblings, so porting any one alone lands a validator whose cross-field
// requirement points at a field the schema does not define. Every test named in that held-back list
// is restored below, and `an invalid ledger backs no state` points at `bad.json` again rather than at
// an authored malformed id, because the fields those records get wrong are now fields.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repoRoot } from "./paths.mjs";
import {
  animationProblems,
  measurementsVerdict,
  visualReferenceProblems,
} from "./reference-measurements.mjs";
import {
  animationInventory,
  provenanceVerdict,
  visualReferenceWork,
} from "./reference-provenance.mjs";
import { ANIMATION_FACETS, VISUAL_REFERENCE_STATES } from "./reference-vocabulary.mjs";

const ROOT = repoRoot(import.meta.url);
const FIX = join(ROOT, ".playdreams/scripts/__fixtures__/visual-reference");
const load = (n) => JSON.parse(readFileSync(join(FIX, n), "utf8"));
// THE PRE-CHANGE FORM OF THESE RECORDS, and `behavioural` goes with the other two deliberately.
// Before this change an animation had no field that COMPELLED a behavioural block, so nobody wrote
// one: a win screen's confetti was a feature-checklist line, not a sampled measurement. Stripping
// only the two new keys would leave behind a behavioural block that never existed and test a record
// nobody ever wrote. What the assertion has to show is that the record as builds ACTUALLY recorded
// it — a plain measurement with no provenance, no facets and no sampling — was legal.
const strip = (doc) => ({
  ...doc,
  measurements: doc.measurements.map(
    ({ visualReference, animation, behavioural, ...rest }) => rest,
  ),
});
const problemsFor = (doc, id) => measurementsVerdict(doc).problems.filter((p) => p.includes(id));

// ── the corpus, both halves ──────────────────────────────────────────────────

test("FIRED BEFORE: every bad record validated cleanly while these were not fields", () => {
  const bad = load("bad.json");
  const v = measurementsVerdict(strip(bad));
  assert.equal(
    v.ok,
    true,
    `with \`visualReference\` and \`animation\` removed the bad corpus must validate — that IS the defect, and a fixture that fails here is testing something else: ${v.problems.slice(0, 3).join(" · ")}`,
  );
});

test("PASSES AFTER: every bad record is refused, by the rule its own `_kills` names", () => {
  const bad = load("bad.json");
  const v = measurementsVerdict(bad);
  assert.equal(v.ok, false);
  for (const m of bad.measurements) {
    const hits = problemsFor(bad, m.id);
    assert.ok(
      hits.length,
      `${m.id} is in the bad corpus for "${m._defect}" and nothing refused it — the corpus is frozen precisely so this cannot go quiet`,
    );
  }
});

test("the good corpus validates — the rules refuse the defect, not the shape", () => {
  const v = measurementsVerdict(load("good.json"));
  assert.equal(v.ok, true, v.problems.join(" · "));
  assert.equal(v.counts.visualReference, 4);
  assert.equal(v.counts.animation, 1);
});

// ── the four named fixtures, each asserted on its own rule ───────────────────
// Named individually rather than left to the loop above: a corpus-wide "something fired" passes when
// the WRONG thing fires, and two of these records differ from a legal one by a single field.

test("`from-visual-reference` with no citation is refused — the state cannot be asserted", () => {
  const hits = problemsFor(load("bad.json"), "M-950");
  assert.ok(
    hits.some((p) => p.includes("citedFrames")),
    hits.join(" · "),
  );
  // And the near-miss: prose in the array is the same refusal, because the weakest legal answer must
  // not be the one that turns the rule off.
  const prose = problemsFor(load("bad.json"), "M-953");
  assert.ok(
    prose.some((p) => p.includes("no readable f_#### frame index")),
    prose.join(" · "),
  );
});

test("an animation claim from a SINGLE frame is refused by the existing behavioural machinery", () => {
  const hits = problemsFor(load("bad.json"), "M-951");
  assert.ok(
    hits.some((p) => p.includes("sampleFrames") && p.includes("at least two")),
    "an animation record must reach the behavioural rules, not a second weaker copy of them",
  );
});

test("an animation claim whose frames do not SPAN the animation is refused", () => {
  const hits = problemsFor(load("bad.json"), "M-952");
  assert.ok(
    hits.some((p) => p.includes("of one period")),
    `36 consecutive frames covering 0.37 of one cycle is n = 1 with a bigger number on it: ${hits.join(" · ")}`,
  );
});

test("a screen claiming visual reference for a screen the footage never shows is refused", () => {
  const phantom = load("phantom.json");
  // The record validator passes it, and that is CORRECT — nothing in a single record can know what
  // the footage contains. The refusal has to come from the recall layer, which reads the design's
  // own inventory. Asserting both halves is what shows the division of labour is real.
  assert.equal(measurementsVerdict(phantom).ok, true, "a record cannot see the inventory");
  const v = provenanceVerdict({ root: FIX, docsDir: ".", measurementsPath: "phantom.json" });
  const c = v.concepts.find((x) => x.concept === "citedSubjectsExist");
  assert.equal(c.status, "violated");
  assert.ok(
    c.missing.some((m) => m.includes("M-970") && m.includes("[unknown]")),
    c.missing.join(" · "),
  );
});

// ── the laundering routes, which are the ones an adversary reaches for ───────

test("the cheap state cannot be laundered into the expensive one, or the reverse", () => {
  const bad = load("bad.json");
  const launder = problemsFor(bad, "M-954");
  assert.ok(
    launder.some((p) => p.includes("contradiction")),
    "citedFrames under no-reference-in-footage",
  );
  assert.ok(
    launder.some((p) => p.includes("gapKind")),
    "the one thing the cheap state costs",
  );
  assert.ok(
    launder.some((p) => p.includes('confidence:"high"')),
    "and it cannot read as an observation",
  );
  // The reverse direction: a gap kind on a record that claims to have used the footage.
  const p = visualReferenceProblems(
    {
      confidence: "medium",
      visualReference: {
        state: "from-visual-reference",
        subject: "x",
        citedFrames: ["f_00010"],
        gapKind: "coverage",
      },
    },
    "here",
  );
  assert.ok(
    p.some((x) => x.includes("contradicts")),
    p.join(" · "),
  );
});

test("`no-reference-in-footage` stays CHEAP — a state and one gapKind, nothing else", () => {
  // If the honest answer costs more than the flattering one, it gets laundered. This asserts the
  // price stays two fields, and it is a real constraint: a future rule that adds a third requirement
  // to this state breaks here on purpose.
  const p = visualReferenceProblems(
    {
      confidence: "medium",
      visualReference: {
        state: "no-reference-in-footage",
        subject: "Coin reward flight",
        gapKind: "coverage",
      },
    },
    "here",
  );
  assert.deepEqual(p, []);
});

test("an invented state is refused — the enum cannot be widened by spelling", () => {
  assert.ok(
    problemsFor(load("bad.json"), "M-959").some((p) => p.includes(VISUAL_REFERENCE_STATES[0])),
  );
});

// ── the facet partition ──────────────────────────────────────────────────────

test("every facet must be placed — an omitted one is a question nobody asked", () => {
  assert.ok(
    problemsFor(load("bad.json"), "M-955").some(
      (p) => p.includes('"direction"') && p.includes("unplaced"),
    ),
    "the confetti defect exactly: a checklist with no row for which way it falls",
  );
  // A facet in BOTH lists is established and undetermined at once; a facet listed twice inflates
  // coverage. Neither is reachable from the frozen corpus, so both are asserted directly.
  const dup = animationProblems(
    {
      visualReference: { state: "from-visual-reference" },
      behavioural: {},
      animation: {
        name: "x",
        facets: { established: ["direction"], undetermined: ANIMATION_FACETS },
      },
    },
    "here",
  );
  assert.ok(
    dup.some((p) => p.includes("more than once")),
    dup.join(" · "),
  );
  const invented = animationProblems(
    {
      visualReference: { state: "from-visual-reference" },
      behavioural: {},
      animation: { name: "x", facets: { established: ["vibes"], undetermined: ANIMATION_FACETS } },
    },
    "here",
  );
  assert.ok(
    invented.some((p) => p.includes('"vibes"')),
    invented.join(" · "),
  );
});

test("a facet cannot be `established` over footage the record says does not show it", () => {
  assert.ok(
    problemsFor(load("bad.json"), "M-956").some((p) => p.includes("established")),
    "establishing how something animates from evidence the record denies having",
  );
});

test("an animation record must go through `behavioural`, not around it", () => {
  assert.ok(problemsFor(load("bad.json"), "M-957").some((p) => p.includes("behavioural")));
});

// ── the recall source ────────────────────────────────────────────────────────

test("the animation inventory is mined from the flowchart, `[unknown]` rows excluded", () => {
  const inv = animationInventory(readFileSync(join(FIX, "screens-flowchart.md"), "utf8"));
  assert.equal(inv.ok, true, inv.why);
  assert.deepEqual(
    inv.entries.map((e) => e.name),
    ["Win confetti", "Coin reward flight", "Pause tray slide", "Win coin burst"],
  );
  assert.equal(inv.entries[0].surface, "S1 Win celebration");
  assert.deepEqual(
    inv.excluded.map((e) => e.name),
    ["Level card entry"],
  );
});

test("NO ANIMATION TABLE IS A VIOLATION, never a clean pass over zero expectations", () => {
  // The G36 shape, and the reason this test exists at its own name: `tree-convention-gate.mjs`
  // returned `{block:false}` when there was no engine project and was inert for this project's
  // entire life. Nothing-enumerated must never look like everything-passed.
  const v = provenanceVerdict({
    root: join(FIX, "no-animations"),
    docsDir: ".",
    measurementsPath: join(FIX, "good.json"),
  });
  const c = v.concepts.find((x) => x.concept === "animationInventory");
  assert.equal(c.status, "violated");
  assert.equal(c.epistemic, "unknown");
  assert.equal(v.ok, false);
  assert.equal(v.counts.animations, 0);
});

test("an animation the inventory names and nothing measures is its OWN violation", () => {
  const v = provenanceVerdict({ root: FIX, docsDir: ".", measurementsPath: "good.json" });
  // `Win confetti` is measured by M-961. `Coin reward flight` and `Pause tray slide` carry a state
  // but no animation record, so they are unmeasured and must each say so by name — the difference
  // between "checked and fine" and "nobody has said anything", which is the whole point.
  const named = (n) => v.concepts.find((c) => c.concept === `animation:${n}`);
  assert.equal(named("A1 Win confetti").status, "satisfied");
  for (const n of ["A2 Coin reward flight", "A3 Pause tray slide"]) {
    const c = named(n);
    assert.equal(c.status, "violated", n);
    assert.equal(c.epistemic, "unknown", n);
    assert.ok(c.why.includes("NO MEASUREMENT MEASURES THIS ANIMATION"));
  }
});

test("one generically named record cannot stand in for two inventory rows", () => {
  // The ui-fidelity lesson, imported rather than relearned: its first version matched with a
  // bidirectional substring and consumed nothing, so ONE `badge` record satisfied both `Coin badge`
  // and `Lives badge` and the report read "decomposed into 2 individually addressable element(s)" —
  // a false statement of fact, exit 0, nobody lying. Generic naming was enough.
  //
  // Here the generic name is "Win", which is a candidate for BOTH `Win confetti` and `Win coin
  // burst`. It must satisfy exactly one, and the other must stay reported as unmeasured.
  const good = load("good.json");
  const generic = good.measurements
    .filter((m) => m.animation)
    .map((m) => ({ ...m, animation: { ...m.animation, name: "Win" } }));
  const v = provenanceVerdict({ root: FIX, docsDir: ".", doc: { ...good, measurements: generic } });
  const rows = v.concepts.filter((c) => c.concept.startsWith("animation:"));
  assert.equal(rows.length, 4, "four animation rows in the fixture inventory");
  assert.equal(
    rows.filter((c) => c.status === "satisfied").length,
    1,
    "one record satisfies exactly one row — the other three stay unmeasured and named",
  );
});

test("the verdict bridges into reference-work as outstanding work", () => {
  const v = provenanceVerdict({ root: FIX, docsDir: ".", measurementsPath: "good.json" });
  const work = visualReferenceWork(v);
  assert.ok(work.length);
  assert.ok(work.every((w) => w.id.startsWith("visual-reference:")));
  assert.ok(
    work.some((w) => w.status === "unknown"),
    "an unstated screen or animation is undetermined work",
  );
});

test("an invalid ledger backs no state", () => {
  // `bad.json` IS BACK, AND IT IS NOW A REAL ASSERTION. This test used to author its own invalidity
  // — a malformed id on a copy of the good corpus — because `bad.json` was invalid only under the
  // `visualReference`/`animation` record rules, which had not landed: pointing at it then asserted a
  // refusal that nothing performed, which is a green test proving nothing. Those rules are landed, so
  // the corpus refuses itself and the bridge is proved on the evidence it was always meant to use:
  // an unvalidatable ledger must take the state down with it rather than being read past.
  assert.equal(
    measurementsVerdict(load("bad.json")).ok,
    false,
    "the frozen bad corpus must actually be invalid",
  );
  const v = provenanceVerdict({ root: FIX, docsDir: ".", measurementsPath: "bad.json" });
  const c = v.concepts.find((x) => x.concept === "measurementLedger");
  assert.equal(c.status, "violated");
  assert.equal(c.epistemic, "unknown");
});

// ── KNOWN UNFIXED ────────────────────────────────────────────────────────────
// These tests assert that certain defeats STILL WORK. That is not a gap in the suite, it is the
// suite's most load-bearing part: a hole nobody has written down is a hole somebody rediscovers by
// shipping through it. Each of these fails the day a hole is closed, and the fixture says which.

test("KNOWN UNFIXED: a resolvable citation proves the frames were NAMED, not that anyone looked", () => {
  const v = measurementsVerdict(load("still-passes.json"));
  assert.equal(
    v.ok,
    true,
    `these must keep passing until somebody closes the hole: ${v.problems.join(" · ")}`,
  );
  // M-981 is the central limit and the one most likely to be overstated in a report. Seventeen
  // correct frame filenames are typeable from the extractor's directory listing without opening one
  // image, and downward-falling confetti can be built beside them. What the state buys is
  // FALSIFIABILITY — a human opening the cited frame settles it in one look, and the record says
  // which frame to open. It does not buy that the look happened.
  const m = load("still-passes.json").measurements.find((x) => x.id === "M-981");
  assert.deepEqual(visualReferenceProblems(m, "here"), []);
});

test("KNOWN UNFIXED: the behavioural timescales are still author-declared, so a deflated cycle still buys a narrow window", () => {
  // Inherited whole from reference-measurements.mjs's own KNOWN UNFIXED block, and it is the same
  // gap that file's header states rather than a second one. M-980 cites the SAME 36 consecutive
  // frames M-952 is refused for and passes, because declaring `cycleTimescaleMs: 140` makes 299 ms
  // read as 2.14 periods. The animation field was deliberately NOT built to depend on this being
  // closed, and it does not paper over it: the fix is a SOURCE (`cycleTimescaleFrom` citing a
  // distinct, non-self, scalar timing record), which is a migration, not a tightening.
  const doc = load("still-passes.json");
  const narrow = { ...doc, measurements: doc.measurements.filter((m) => m.id === "M-980") };
  assert.equal(measurementsVerdict(narrow).ok, true);
  const refused = load("bad.json").measurements.find((m) => m.id === "M-952");
  assert.deepEqual(
    narrow.measurements[0].behavioural.sampleFrames,
    refused.behavioural.sampleFrames,
    "same frames, opposite verdicts — the denominator is the author's",
  );
});

test("KNOWN UNFIXED: `facets.established` is author-declared — no estimator reads a direction off pixels", () => {
  // M-982 marks all ten facets established. Nothing recomputes an easing curve or a stagger from
  // frames; the sampling rules make the look POSSIBLE and cannot make it ACTUAL. Same shape as
  // `shading.provenance: "author-reported"`, and it should probably acquire the same confidence cap
  // — that is a follow-up, not something this test pretends is already true.
  const m = load("still-passes.json").measurements.find((x) => x.id === "M-982");
  assert.equal(m.animation.facets.established.length, ANIMATION_FACETS.length);
  assert.deepEqual(animationProblems(m, "here"), []);
});

test("KNOWN UNFIXED: an animation the inventory omits is invisible, and under-writing the table passes cleanly", () => {
  // The exact analogue of ui-fidelity's shipped ceiling ("a screen whose table lists 3 of its 9 real
  // elements passes cleanly at 3/3"), and it needs no defect and no bad intent. A one-row inventory
  // over a game with four animations reports a clean 1 of 1. NOTHING HERE FIXES THAT — it is the
  // honest ceiling of deriving recall from a document a human wrote. What the enumeration buys is
  // that the missing rows are a DOCUMENT problem somebody can see, not a silence nobody can.
  const md =
    "## Animation inventory\n\n| # | Animation | Kind |\n|---|---|---|\n| A1 | **Win confetti** | burst |\n";
  const inv = animationInventory(md);
  assert.equal(inv.ok, true);
  assert.equal(
    inv.entries.length,
    1,
    "one row, and the other three animations are simply not asked about",
  );
});

// ── the additive guarantee, against FROZEN ledgers ──────────────────────────
// A record with no `visualReference` and no `animation` must not become a problem, so an existing
// ledger keeps validating and nobody's in-flight work breaks mid-session. That is a statement about
// SHAPE, and it belongs on a fixture rather than on a live ledger several agents are writing to.

test("SAFE NOW: a ledger with none of the new fields validates untouched", () => {
  // One record of every measurement kind, plus `behavioural`, and not one of the two new fields. It
  // stays at `schemaVersion: 1` on purpose: a PRE-CHANGE ledger that has been migrated is not one,
  // and the additive guarantee is exactly the promise made to a ledger that has not migrated.
  const legacy = load("legacy.json");
  assert.equal(legacy.schemaVersion, 1, "the pre-change ledger must stay pre-change");
  const v = measurementsVerdict(legacy);
  assert.equal(v.ok, true, v.problems.join(" · "));
  assert.equal(v.counts.total, 7);
  assert.equal(v.counts.visualReference, 0);
  assert.equal(v.counts.animation, 0);
  // Every kind is represented, so "optional" is proved across the schema rather than on one record.
  for (const k of ["layout", "structure", "colour", "timing", "count", "ui-element"])
    assert.ok(v.counts[k] > 0, `${k} must be exercised — the additive guarantee is per kind`);
});

test("SAFE NOW: the corpora frozen BEFORE this change still validate", () => {
  // The stronger half, and it costs nothing to assert: these two files were frozen by earlier work
  // and neither has ever heard of `visualReference`. If the new fields had leaked a requirement into
  // `recordProblems`, these would be the first things to break.
  for (const rel of ["behavioural-sampling/good.json", "shading-claims/good.json"]) {
    const doc = JSON.parse(
      readFileSync(join(ROOT, ".playdreams/scripts/__fixtures__", rel), "utf8"),
    );
    const v = measurementsVerdict(doc);
    assert.equal(v.ok, true, `${rel}: ${v.problems.slice(0, 3).join(" · ")}`);
    assert.equal(v.counts.visualReference, 0, `${rel} predates the field`);
    assert.equal(v.counts.animation, 0, `${rel} predates the field`);
  }
});
