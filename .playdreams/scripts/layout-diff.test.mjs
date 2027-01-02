import assert from "node:assert/strict";
import test from "node:test";
import {
  ADVISORY,
  BLOCKING,
  comparabilityWarnings,
  diffLayouts,
  diffScreens,
  pickScreen,
  tally,
  UNDETERMINED,
} from "./layout-diff.mjs";
import {
  anchorByUniqueType,
  boxDelta,
  classOf,
  matchComponents,
  mirrorPairCount,
  orderInversions,
  pairCost,
} from "./layout-match.mjs";
import { deriveTolerances, mirrorResiduals, perceptualFloor } from "./layout-tolerance.mjs";

const comp = (id, type, [x, y, w, h], extra = {}) => ({
  id,
  type,
  box: { x, y, w, h },
  confidence: 0.7,
  evidence: "test",
  ...extra,
});

const screen = (id, components, absences = []) => ({
  id,
  role: "gameplay",
  totalS: 100,
  components,
  absences,
  board: { clearEvents: 4 },
});

const absent = (type) => ({ type, found: false, evidence: "test" });

// The reference gameplay screen, at the coordinates the real artifact carries.
const REF = screen(
  "screen-01",
  [
    comp("r-play", "play-area", [0, 0.24, 1, 0.579]),
    comp("r-shelf", "tray-shelf", [0.237, 0.101, 0.525, 0.086], {
      count: { count: 4, countable: true },
    }),
    comp("r-score", "action-driven-readout", [0.425, 0.058, 0.229, 0.039]),
    comp("r-left", "action-driven-readout", [0.017, 0.043, 0.113, 0.056], { mirrorOf: "r-right" }),
    comp("r-right", "static-chrome", [0.867, 0.043, 0.133, 0.094], { mirrorOf: "r-left" }),
  ],
  [absent("timer"), absent("button")],
);

test("classOf folds button into chrome so a mirror award is not a layout difference", () => {
  assert.equal(classOf("button"), classOf("static-chrome"));
  assert.equal(classOf("nonsense"), "unknown");
});

test("pairCost rises with distance and is only nudged by a type disagreement", () => {
  const a = comp("a", "static-chrome", [0.1, 0.1, 0.1, 0.1]);
  const near = comp("b", "static-chrome", [0.11, 0.1, 0.1, 0.1]);
  const far = comp("c", "static-chrome", [0.6, 0.1, 0.1, 0.1]);
  const wrongType = comp("d", "timer", [0.11, 0.1, 0.1, 0.1]);
  assert.ok(pairCost(a, near) < pairCost(a, far));
  assert.ok(pairCost(a, wrongType) > pairCost(a, near));
  // ...but not enough to lose to a component half a screen away.
  assert.ok(pairCost(a, wrongType) < pairCost(a, far));
});

test("matchComponents pairs greedily and leaves the rest reported, not forced", () => {
  const refs = [comp("r1", "static-chrome", [0.1, 0.1, 0.1, 0.05])];
  const builds = [
    comp("b1", "static-chrome", [0.12, 0.1, 0.1, 0.05]),
    comp("b2", "timer", [0.8, 0.9, 0.1, 0.05]),
  ];
  const m = matchComponents(refs, builds);
  assert.equal(m.pairs.length, 1);
  assert.equal(m.pairs[0].build.id, "b1");
  assert.deepEqual(
    m.unmatchedBuild.map((c) => c.id),
    ["b2"],
  );
  assert.equal(m.unmatchedReference.length, 0);
});

test("matchComponents is deterministic under a re-ordered input", () => {
  const refs = REF.components;
  const builds = REF.components.map((c) => ({ ...c, id: `b-${c.id}` }));
  const a = matchComponents(refs, builds).pairs.map((p) => `${p.reference.id}->${p.build.id}`);
  const b = matchComponents(refs, [...builds].reverse()).pairs.map(
    (p) => `${p.reference.id}->${p.build.id}`,
  );
  assert.deepEqual(a.sort(), b.sort());
});

test("anchorByUniqueType recovers a component that moved further than geometry allows", () => {
  const refs = [comp("r-shelf", "tray-shelf", [0.24, 0.1, 0.52, 0.09])];
  const builds = [comp("b-shelf", "tray-shelf", [0.13, 0.66, 0.78, 0.08])];
  assert.equal(matchComponents(refs, builds).pairs.length, 0 + 1);
  assert.equal(matchComponents(refs, builds).pairs[0].anchoredBy, "type");
});

test("anchorByUniqueType refuses when the type is not unique on both sides", () => {
  const refs = [comp("r1", "action-driven-readout", [0.1, 0.1, 0.1, 0.05])];
  const builds = [
    comp("b1", "action-driven-readout", [0.8, 0.9, 0.1, 0.05]),
    comp("b2", "action-driven-readout", [0.9, 0.9, 0.1, 0.05]),
  ];
  assert.equal(anchorByUniqueType(refs, builds).pairs.length, 0);
  assert.equal(anchorByUniqueType(refs, []).unmatchedReference.length, 1);
});

test("anchorByUniqueType never anchors on `unknown` — a refusal is not a behaviour", () => {
  const refs = [comp("r1", "unknown", [0.1, 0.1, 0.1, 0.05])];
  const builds = [comp("b1", "unknown", [0.8, 0.9, 0.1, 0.05])];
  assert.equal(anchorByUniqueType(refs, builds).pairs.length, 0);
});

test("boxDelta reports per-axis movement in the reference's own space", () => {
  const d = boxDelta({ x: 0.2, y: 0.1, w: 0.5, h: 0.08 }, { x: 0.2, y: 0.7, w: 0.5, h: 0.08 });
  assert.equal(d.dx, 0);
  assert.equal(d.dy, 0.6);
  assert.equal(d.centreDist, 0.6);
});

test("orderInversions fires on a swapped stack and stays silent on a level one", () => {
  const pair = (r, b) => ({ reference: r, build: b });
  const shelfAbove = pair(
    comp("r-shelf", "tray-shelf", [0.2, 0.1, 0.5, 0.08]),
    comp("b-shelf", "tray-shelf", [0.2, 0.72, 0.5, 0.08]),
  );
  const board = pair(
    comp("r-play", "play-area", [0, 0.24, 1, 0.58]),
    comp("b-play", "play-area", [0, 0.15, 1, 0.5]),
  );
  assert.equal(orderInversions([shelfAbove, board]).length, 1);
  assert.equal(orderInversions([shelfAbove, shelfAbove]).length, 0);
});

test("mirrorPairCount counts symmetry, never the awarded button type", () => {
  assert.equal(mirrorPairCount(REF.components), 1);
  assert.equal(REF.components.filter((c) => c.type === "button").length, 0);
});

test("pickScreen takes the longest-lived screen of the requested role", () => {
  const doc = {
    screens: [
      { id: "s1", role: "gameplay", totalS: 10, components: [], absences: [] },
      { id: "s2", role: "gameplay", totalS: 90, components: [], absences: [] },
      { id: "s3", role: "popup", totalS: 400, components: [], absences: [] },
    ],
  };
  assert.equal(pickScreen(doc, "gameplay").id, "s2");
  assert.equal(pickScreen(doc, "menu"), null);
});

test("an identical build produces an empty gap list", () => {
  const build = screen(
    "b",
    REF.components.map((c) => ({ ...c, id: `b-${c.id}` })),
    REF.absences,
  );
  const { gaps } = diffScreens(REF, build);
  assert.deepEqual(gaps, []);
});

// The regression this tool exists for: the ORIGINAL build, as the director found it.
// Template HUD with a countdown timer, shelf on the bottom edge holding six.
test("the original build's real defects each surface as a named gap", () => {
  const original = screen(
    "b-01",
    [
      comp("b-play", "play-area", [0, 0.15, 1, 0.5]),
      comp("b-shelf", "tray-shelf", [0.13, 0.66, 0.78, 0.075], {
        count: { count: 6, countable: true },
      }),
      comp("b-timer", "timer", [0.02, 0.01, 0.2, 0.05]),
      comp("b-score", "action-driven-readout", [0.78, 0.01, 0.2, 0.05]),
    ],
    [absent("button")],
  );
  const { gaps } = diffScreens(REF, original);
  const kinds = gaps.map((g) => g.kind);

  // 1. the timer the reference proved absent
  const timer = gaps.find((g) => g.kind === "forbidden-present" && g.item === "timer");
  assert.ok(timer, "a timer absent from the reference and present in the build must be a gap");
  assert.equal(timer.severity, BLOCKING);

  // 2. the shelf on the wrong edge, holding the wrong number
  const shelf = gaps.find((g) => g.kind === "position" && g.item.includes("r-shelf"));
  assert.ok(shelf, "the shelf moved from y~0.14 to y~0.70 must be a position gap");
  assert.ok(gaps.some((g) => g.kind === "count" && g.detail.includes("holds 6")));

  // 3. the shelf/board stack inverted
  assert.ok(kinds.includes("order"), "shelf-below-board must invert the reference's stacking");

  // 4. the centred score has nothing at its coordinates, and the two flanking
  //    buttons are gone: the build's top bar occupies the corners with a timer and a
  //    right-aligned score, so what the reference centres is simply absent.
  assert.ok(gaps.some((g) => g.kind === "component-missing" && g.item.includes("r-score")));
  assert.ok(gaps.some((g) => g.kind === "mirror-pairs" && g.detail.includes("build has 0")));
  // the timer occupying the reference's left button is named twice over — once as a
  // type the reference proved absent, once as the wrong behaviour in that slot
  assert.ok(gaps.some((g) => g.kind === "type" && g.detail.includes("build behaves as timer")));
});

test("an UNDETERMINED absence is not evidence and never becomes a gap", () => {
  const ref = screen(
    "r",
    [comp("r-a", "static-chrome", [0.1, 0.1, 0.1, 0.05])],
    [{ type: "timer", found: false, undetermined: true, evidence: "clip too short" }],
  );
  const build = screen("b", [
    comp("b-a", "static-chrome", [0.1, 0.1, 0.1, 0.05]),
    comp("b-t", "timer", [0.8, 0.9, 0.1, 0.05]),
  ]);
  const { gaps } = diffScreens(ref, build);
  assert.equal(gaps.filter((g) => g.kind === "forbidden-present").length, 0);
  // it is still an unpaired component, and is reported as exactly that
  assert.ok(gaps.some((g) => g.kind === "component-extra" && g.item.includes("b-t")));
});

test("a reference type with no build counterpart is a required-absent gap", () => {
  const build = screen("b", [comp("b-play", "play-area", [0, 0.24, 1, 0.579])]);
  const { gaps } = diffScreens(REF, build);
  assert.ok(gaps.some((g) => g.kind === "required-absent" && g.item === "tray-shelf"));
});

test("tally splits blocking from advisory and undetermined", () => {
  const t = tally([
    { kind: "position", category: "position", severity: BLOCKING },
    { kind: "position", category: "position", severity: BLOCKING },
    { kind: "size", category: "size", severity: ADVISORY },
    { kind: "type", category: "type", severity: UNDETERMINED },
  ]);
  assert.equal(t.total, 4);
  assert.equal(t.blocking, 2);
  assert.equal(t.advisory, 1);
  assert.equal(t.undetermined, 1);
  assert.deepEqual(t.byCategory, { position: 2, size: 1, type: 1 });
});

// --- the derived match threshold ------------------------------------------------

test("mirrorResiduals measures the analyser's error against its own symmetry claim", () => {
  const r = mirrorResiduals({ screens: [REF] });
  assert.equal(r.pairs, 1);
  // r-left centre 0.0735, r-right centre 0.9335 -> |sum - 1| = 0.007
  assert.equal(r.centre.length, 2);
  assert.ok(r.centre[0] > 0.006 && r.centre[0] < 0.008);
});

test("perceptualFloor is half the smallest structural band, ignoring the play area", () => {
  const f = perceptualFloor({ screens: [REF] });
  assert.equal(f.bandHeight, 0.086); // the shelf, not the 0.579-tall board
  assert.equal(f.value, 0.043);
});

test("deriveTolerances takes the LARGER of instrument error and perceptual floor", () => {
  const d = deriveTolerances({ screens: [REF] });
  assert.equal(d.ok, true);
  assert.equal(d.position, Math.max(d.instrument.centreMax, d.perceptual.value));
  assert.ok(d.size >= d.position, "a box is the more error-prone measurement");
  assert.match(d.basis, /largest deviation from perfect symmetry/);
});

test("deriveTolerances refuses rather than inventing a number it cannot defend", () => {
  const bare = {
    screens: [
      {
        id: "s",
        role: "gameplay",
        totalS: 1,
        absences: [],
        components: [comp("a", "static-chrome", [0.1, 0.1, 0.05, 0.05])],
      },
    ],
  };
  const d = deriveTolerances(bare);
  assert.equal(d.ok, false);
  assert.match(d.reason, /neither the instrument's error nor the perceptual floor/);
});

test("a type gap with an unclassified side is undetermined, never blocking", () => {
  const build = screen(
    "b",
    REF.components.map((c) => ({
      ...c,
      id: `b-${c.id}`,
      type: c.id === "r-score" ? "unknown" : c.type,
    })),
    REF.absences,
  );
  const { gaps } = diffScreens(REF, build, { posTol: 0.043, sizeTol: 0.045 });
  const t = gaps.filter((g) => g.kind === "type");
  assert.equal(t.length, 1);
  assert.equal(t[0].severity, UNDETERMINED);
  assert.match(t[0].detail, /declining to decide/);
});

test("a count mismatch is blocking and a count that could not be observed is not", () => {
  const mk = (count) =>
    screen("b", [
      comp("b-shelf", "tray-shelf", [0.237, 0.101, 0.525, 0.086], count ? { count } : {}),
    ]);
  const wrong = diffScreens(REF, mk({ count: 6, countable: true })).gaps.find(
    (g) => g.kind === "count",
  );
  assert.equal(wrong.severity, BLOCKING);
  const unknown = diffScreens(REF, mk(null)).gaps.find((g) => g.kind === "count");
  assert.equal(unknown.severity, UNDETERMINED);
});

test("the diff reports the threshold it scored against", () => {
  const build = screen(
    "b",
    REF.components.map((c) => ({ ...c, id: `b-${c.id}` })),
    REF.absences,
  );
  const res = diffLayouts({ screens: [REF] }, { screens: [build] });
  assert.equal(res.tolerance.position, 0.043);
  assert.equal(res.tolerance.overridden, false);
  const forced = diffLayouts({ screens: [REF] }, { screens: [build] }, { posTol: 0.02 });
  assert.equal(forced.tolerance.position, 0.02);
  assert.equal(forced.tolerance.overridden, true);
});

test("diffLayouts refuses rather than guesses when a side has no gameplay screen", () => {
  const refDoc = { screens: [REF] };
  assert.equal(diffLayouts(refDoc, { screens: [] }).ok, false);
  assert.match(diffLayouts(refDoc, { screens: [] }).reason, /never showed steady play/);
  assert.equal(diffLayouts({ screens: [] }, refDoc).ok, false);
});

test("a side with no board action events is flagged, not silently counted", () => {
  const blind = {
    ...screen("b-01", [comp("b-a", "static-chrome", [0.1, 0.1, 0.1, 0.05])]),
    board: { clearEvents: 0, actionEvents: 0 },
  };
  const res = diffLayouts(
    { screens: [{ ...REF, board: { actionEvents: 220, clearEvents: 40 } }] },
    { screens: [blind] },
  );
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0], /^build: no board action events/);
});

test("diffLayouts reports scope and counts on a real comparison", () => {
  const build = screen(
    "b-01",
    REF.components.map((c) => ({ ...c, id: `b-${c.id}` })),
    REF.absences,
  );
  const res = diffLayouts({ screens: [REF] }, { screens: [build] });
  assert.equal(res.ok, true);
  assert.equal(res.counts.blocking, 0);
  assert.equal(res.scope.referenceScreen, "screen-01");
  assert.equal(res.scope.buildScreen, "b-01");
});

// --- the two ways "the same analyser" is still not the same measurement ----------

const doc = (captureW, analysisW, bars = 0) => ({
  captureSize: { w: captureW },
  analysis: { analysisSize: { w: analysisW }, crop: { bars: { top: bars, bottom: 0 } } },
  screens: [REF],
});

test("a coarser analysis scale on one side is reported, with the width that fixes it", () => {
  // the real case: reference 240/576 = 0.417, build 240/1080 = 0.222
  const w = comparabilityWarnings(doc(576, 240), doc(1080, 240));
  assert.equal(w.length, 1);
  assert.match(w[0], /analysis scale differs/);
  assert.match(w[0], /--width 450/);
});

test("matched analysis scale raises no warning", () => {
  assert.deepEqual(comparabilityWarnings(doc(576, 240), doc(1080, 450)), []);
});

test("a letterbox on one side only is reported — it shifts every coordinate", () => {
  const w = comparabilityWarnings(doc(576, 240, 0), doc(1080, 450, 23));
  assert.equal(w.length, 1);
  assert.match(w[0], /letterbox differs/);
  assert.match(w[0], /normalized against the CROPPED frame/);
});

test("comparability warnings reach the diff result", () => {
  const res = diffLayouts(doc(576, 240, 0), doc(1080, 240, 23));
  assert.equal(res.warnings.filter((w) => /analysis scale differs/.test(w)).length, 1);
  assert.equal(res.warnings.filter((w) => /letterbox differs/.test(w)).length, 1);
});
