import assert from "node:assert/strict";
import test from "node:test";
import { cadence, changeThresholds, coupling } from "./footage-coupling.mjs";
import { allAlike, matchStates, maxAlike, sameItemDistances } from "./footage-likeness.mjs";
import { inferRules } from "./footage-rule-battery.mjs";
import {
  episodes,
  histogram,
  scoreRule,
  settle,
  transitions,
  wilsonLow,
} from "./footage-rules.mjs";

const FACE = { a: [10, 10, 10], b: [200, 200, 200], c: [90, 20, 150] };
const COMPS = [
  { id: "play", type: "play-area" },
  { id: "score", type: "action-driven-readout" },
];

// Build a synthetic trace: a scripted world where the rules are KNOWN, so the
// inference can be checked against ground truth rather than against itself.
function makeTrace(script, { fps = 12, hold = 4 } = {}) {
  const frames = [];
  let i = 0;
  for (const step of script) {
    for (let r = 0; r < (step.frames ?? hold); r++) {
      frames.push({
        i,
        tS: Number((i / fps).toFixed(3)),
        inPlay: step.inPlay !== false,
        filled: step.items.map((_, k) => k),
        desc: step.items.map((f) => FACE[f]),
        comp: { play: 100, score: 10 },
        compDelta: { play: step.boardMoved ? 400 : 1, score: step.scored ? 400 : 1 },
      });
      i++;
    }
  }
  return { video: "synthetic", fps, components: COMPS, frames, capacity: script.capacity };
}

// A world where a PAIR of alike items clears, capacity 4, items arrive one at a time.
const PAIR_WORLD = [
  { items: [], boardMoved: false },
  { items: ["a"], boardMoved: true },
  { items: ["a", "b"], boardMoved: true },
  { items: ["a", "b", "c"], boardMoved: true },
  { items: ["a", "b", "c", "a"], boardMoved: true },
  { items: ["b", "c"], scored: true },
  { items: ["b", "c", "b"], boardMoved: true },
  { items: ["c"], scored: true },
  { items: ["c", "c"], boardMoved: true },
  { items: [], scored: true },
  { items: ["a"], boardMoved: true },
  { items: ["a", "a"], boardMoved: true },
  { items: [], scored: true },
  { items: ["b"], boardMoved: true },
  { items: ["b", "b"], boardMoved: true },
  { items: [], scored: true },
];

// Repeated, because a rule seen sixteen times is not yet a rule by this scoring —
// that pessimism is the point, and the fixture has to respect it rather than the
// scoring being loosened to fit the fixture.
const PAIR_RUN = [...PAIR_WORLD, ...PAIR_WORLD.slice(1), ...PAIR_WORLD.slice(1)];

test("episodes split the trace at every out-of-play gap", () => {
  const frames = [
    ...Array(5).fill({ inPlay: true, filled: [], desc: [], compDelta: {} }),
    ...Array(3).fill({ inPlay: false, filled: [], desc: [], compDelta: {} }),
    ...Array(6).fill({ inPlay: true, filled: [], desc: [], compDelta: {} }),
  ];
  assert.equal(episodes(frames).length, 2);
});

test("settle drops a state that did not hold", () => {
  const t = makeTrace([
    { items: ["a"], frames: 6 },
    { items: ["a", "b"], frames: 1 }, // an item in flight, one frame only
    { items: ["a"], frames: 6 },
  ]);
  const s = settle(t.frames, 3);
  assert.equal(s.length, 2, "the one-frame flicker must not become a state");
  assert.deepEqual(
    s.map((x) => x.filled.length),
    [1, 1],
  );
});

test("settle describes a state by the median of its frames, not one frame", () => {
  const t = makeTrace([{ items: ["a"], frames: 7 }]);
  t.frames[3].desc = [[255, 255, 255]]; // a glow blows out the middle frame
  const [s] = settle(t.frames, 3);
  assert.deepEqual(s.desc[0], FACE.a);
});

test("matchStates pairs items by appearance across a repack, not by slot", () => {
  const a = { desc: [FACE.a, FACE.b, FACE.c] };
  const b = { desc: [FACE.b, FACE.c] }; // 'a' left; the rest shifted left one slot
  const m = matchStates(a, b, 20);
  assert.equal(m.kept, 2);
  assert.equal(m.departed.length, 1);
  assert.deepEqual(m.departed[0], FACE.a);
  assert.equal(m.arrived.length, 0);
});

test("sameItemDistances only samples frames whose occupancy pattern is unchanged", () => {
  const t = makeTrace([
    { items: ["a"], frames: 4 },
    { items: ["a", "b"], frames: 4 },
  ]);
  const d = sameItemDistances(t.frames);
  assert.ok(d.length > 0);
  assert.ok(
    d.every((x) => x === 0),
    "identical frames must measure zero distance",
  );
});

test("wilsonLow is pessimistic on small samples and confident on large ones", () => {
  assert.ok(wilsonLow(3, 3) < 0.5, "three-for-three is not proof");
  assert.ok(wilsonLow(8, 8) > 0.6 && wilsonLow(8, 8) < 0.75);
  assert.ok(wilsonLow(200, 200) > 0.98);
  assert.equal(wilsonLow(0, 0), 0);
});

test("scoreRule refuses a claim the sample never tested", () => {
  const r = scoreRule({ id: "x", statement: "s", confirm: 2, contradict: 0 });
  assert.equal(r.verdict, "undecidable");
  assert.match(r.reason, /only 2 testing observation/);
});

test("scoreRule keeps supported, contradicted and undecidable apart", () => {
  assert.equal(scoreRule({ id: "a", statement: "s", confirm: 200 }).verdict, "supported");
  assert.equal(
    scoreRule({ id: "b", statement: "s", confirm: 2, contradict: 200 }).verdict,
    "contradicted",
  );
  assert.equal(
    scoreRule({ id: "c", statement: "s", confirm: 60, contradict: 40 }).verdict,
    "unsettled",
  );
  assert.equal(
    scoreRule({ id: "d", statement: "s", confirm: 99, contradict: 0, undecidable: "never seen" })
      .verdict,
    "undecidable",
  );
});

test("allAlike and maxAlike group items by appearance", () => {
  assert.equal(allAlike([FACE.a, FACE.a], 20), true);
  assert.equal(allAlike([FACE.a, FACE.b], 20), false);
  assert.equal(maxAlike([FACE.a, FACE.b, FACE.a], 20), 2);
  assert.equal(maxAlike([FACE.a, FACE.b, FACE.c], 20), 1);
});

test("transitions report the occupancy either side of every state change", () => {
  const t = makeTrace(PAIR_WORLD);
  const s = settle(t.frames, 3);
  const tr = transitions(s, 20);
  assert.equal(tr.length, s.length - 1);
  assert.ok(tr.every((x) => x.before !== x.after || x.departed.length + x.arrived.length > 0));
});

test("inference recovers the pair rule from a world built on it", () => {
  const t = makeTrace(PAIR_RUN);
  t.capacity = { ok: true, observedMax: 4, byWidth: 4, agreement: "corroborated", capacity: 4 };
  const r = inferRules(t, { hold: 3, minStates: 10 });
  assert.ok(r.ok, r.reason);
  const by = Object.fromEntries(r.rules.map((x) => [x.id, x]));
  assert.match(by["occupancy-decrease-step"].statement, /falls by exactly 2/);
  assert.equal(by["occupancy-decrease-step"].contradict, 0);
  assert.equal(by["occupancy-increase-step"].contradict, 0);
  assert.equal(by["capacity-bound"].verdict, "supported");
  assert.match(by["capacity-bound"].statement, /at most 4/);
  assert.equal(by["arrival-from-play-area"].contradict, 0);
});

test("inference recovers a THREE rule from a world built on threes", () => {
  const triple = [
    { items: [] },
    { items: ["a"], boardMoved: true },
    { items: ["a", "b"], boardMoved: true },
    { items: ["a", "b", "a"], boardMoved: true },
    { items: ["a", "b", "a", "a"], boardMoved: true },
    { items: ["b"], scored: true },
    { items: ["b", "c"], boardMoved: true },
    { items: ["b", "c", "b"], boardMoved: true },
    { items: ["b", "c", "b", "b"], boardMoved: true },
    { items: ["c"], scored: true },
    { items: ["c", "a"], boardMoved: true },
    { items: ["c", "a", "c"], boardMoved: true },
    { items: ["c", "a", "c", "c"], boardMoved: true },
    { items: ["a"], scored: true },
  ];
  const t = makeTrace(triple);
  const r = inferRules(t, { hold: 3, minStates: 10 });
  const by = Object.fromEntries(r.rules.map((x) => [x.id, x]));
  assert.match(
    by["occupancy-decrease-step"].statement,
    /falls by exactly 3/,
    "the battery must read the step off the data, not off a built-in expectation",
  );
});

test("capacity is refused when the two readings disagree", () => {
  const t = makeTrace(PAIR_WORLD);
  t.capacity = { ok: true, observedMax: 4, byWidth: 7, agreement: "disagreement", capacity: null };
  const r = inferRules(t, { hold: 3, minStates: 10 });
  const cap = r.rules.find((x) => x.id === "capacity-bound");
  assert.equal(cap.verdict, "undecidable");
  assert.match(cap.reason, /do not corroborate/);
});

test("the overflow consequence is always refused when nothing ever overflowed", () => {
  const t = makeTrace(PAIR_WORLD);
  const r = inferRules(t, { hold: 3, minStates: 10 });
  const o = r.rules.find((x) => x.id === "overflow-consequence");
  assert.equal(o.verdict, "undecidable");
  assert.match(o.reason, /never observed above/);
});

test("a change threshold is derived per component, not shared", () => {
  const t = makeTrace(PAIR_WORLD);
  const thr = changeThresholds(t.frames, COMPS);
  assert.ok(thr.play.threshold > 1 && thr.play.threshold < 400);
  assert.ok(thr.score.decidable);
});

test("coupling separates a readout that answers departures from one that does not", () => {
  const t = makeTrace(PAIR_WORLD);
  const s = settle(t.frames, 3);
  const tr = transitions(s, 20);
  const thr = changeThresholds(t.frames, COMPS);
  const c = coupling(tr, COMPS, thr);
  const score = c.find((x) => x.id === "score");
  assert.ok(score.onDeparture > score.onArrival, JSON.stringify(score));
});

test("cadence calls a metronome a metronome and leaves event-driven readouts alone", () => {
  const frames = [];
  for (let i = 0; i < 400; i++)
    frames.push({
      i,
      tS: i / 12,
      inPlay: true,
      filled: [],
      desc: [],
      compDelta: { tick: i % 12 === 0 ? 500 : 1, quiet: 1 },
    });
  const comps = [
    { id: "tick", type: "action-driven-readout" },
    { id: "quiet", type: "static-chrome" },
  ];
  const thr = changeThresholds(frames, comps);
  const c = cadence(frames, comps, thr);
  assert.equal(c.find((x) => x.id === "tick").verdict, "steady beat — time-driven");
  assert.equal(c.find((x) => x.id === "quiet").verdict, "no steady beat");
});

test("histogram counts values without inventing keys", () => {
  assert.deepEqual(histogram([2, 2, 3]), { 2: 2, 3: 1 });
  assert.deepEqual(histogram([]), {});
});
