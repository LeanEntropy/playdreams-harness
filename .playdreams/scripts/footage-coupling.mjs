// footage-coupling — what else on the screen moves when the tracked region moves,
// and whether anything moves on its own.
//
// Two questions, both about fail conditions as much as feedback. First, WHICH
// readouts answer to which event: a counter that only ever moves when something
// leaves the region is a score or a progress meter, and one that moves on arrivals
// is something else. Second, and more important, is anything TIME-DRIVEN: a readout
// that keeps changing on a steady beat while nothing is happening is a clock, and a
// clock implies a fail condition that has nothing to do with the region at all.
//
// The change threshold per component is discovered, not fixed. A raw "the mask
// differed at all" test fires on every component in every frame — antialiasing and
// a drifting background see to that — and reports that everything is coupled to
// everything, which is the same as reporting nothing.
import { otsu } from "./footage-state.mjs";

// Per-component: the level of frame-to-frame change that counts as the component
// actually changing, from the bimodal split of its own observed deltas.
export function changeThresholds(frames, components) {
  const out = {};
  for (const c of components) {
    const vals = frames.map((f) => f.compDelta?.[c.id] ?? 0);
    const split = otsu(vals);
    out[c.id] = {
      threshold: split.ok ? split.threshold : Infinity,
      separation: split.ok ? Number(split.separation.toFixed(3)) : null,
      decidable: Boolean(split.ok && split.separation >= 0.5),
    };
  }
  return out;
}

function changed(t, id, thr) {
  return (t.compDelta?.[id] ?? 0) >= (thr[id]?.threshold ?? Infinity);
}

// P(component changed | event) against P(component changed | no event), for the two
// event kinds the region produces.
export function coupling(transitions, components, thr) {
  const deps = transitions.filter((t) => t.after < t.before);
  const arrs = transitions.filter((t) => t.after > t.before);
  const idle = transitions.filter((t) => t.after === t.before);
  const share = (set, id) =>
    set.length
      ? Number((set.filter((t) => changed(t, id, thr)).length / set.length).toFixed(3))
      : null;
  return components.map((c) => ({
    id: c.id,
    type: c.type,
    decidable: thr[c.id]?.decidable ?? false,
    separation: thr[c.id]?.separation ?? null,
    onDeparture: share(deps, c.id),
    onArrival: share(arrs, c.id),
    onNeither: share(idle, c.id),
    n: { departures: deps.length, arrivals: arrs.length, neither: idle.length },
  }));
}

// Does anything beat on its own? Change events are taken over RAW in-play frames,
// restricted to stretches where the tracked region held still, so a readout that
// only answers to gameplay falls silent and a clock does not. A steady cadence
// (low coefficient of variation) over enough ticks is the signature.
export function cadence(frames, components, thr, { minTicks = 6 } = {}) {
  const quiet = [];
  for (let i = 1; i < frames.length; i++)
    if (frames[i].inPlay && frames[i].filled.join() === frames[i - 1].filled.join())
      quiet.push(frames[i]);
  return components.map((c) => {
    const ticks = [];
    let prev = null;
    for (const f of quiet) {
      if ((f.compDelta?.[c.id] ?? 0) >= (thr[c.id]?.threshold ?? Infinity)) {
        if (prev !== null && f.tS - prev > 0.2) ticks.push(f.tS - prev);
        prev = f.tS;
      }
    }
    if (ticks.length < minTicks)
      return { id: c.id, type: c.type, verdict: "no steady beat", ticks: ticks.length };
    const mean = ticks.reduce((a, b) => a + b, 0) / ticks.length;
    const sd = Math.sqrt(ticks.reduce((a, b) => a + (b - mean) ** 2, 0) / ticks.length);
    const cv = mean ? sd / mean : Infinity;
    return {
      id: c.id,
      type: c.type,
      ticks: ticks.length,
      meanIntervalS: Number(mean.toFixed(3)),
      cv: Number(cv.toFixed(3)),
      verdict: cv < 0.25 ? "steady beat — time-driven" : "no steady beat",
    };
  });
}
