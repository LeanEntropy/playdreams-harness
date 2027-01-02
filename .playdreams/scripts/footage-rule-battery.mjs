// footage-rule-battery — the CANDIDATE RULES a slotted-region trace can be asked to
// settle, and the honest accounting of which ones it actually did.
//
// The questions are fixed in advance and are about SHAPES of rule, not about this
// game: does a thing leave in groups of a fixed size, must something arrive first,
// do the things that leave together look alike, is there a bound and what happens at
// it. A battery written after looking at the answers is not inference, it is fitting.
//
// Every rule reports confirming and contradicting observations. Three outcomes are
// distinct and must stay distinct: the footage SUPPORTS it, the footage CONTRADICTS
// it, and the footage NEVER SHOWED THE SITUATION. The third is a real answer.
//
// Identity-dependent rules are additionally swept across a range of likeness
// thresholds. A verdict that flips when the threshold moves is not a finding, and
// the sweep is what makes that visible instead of hiding it behind one tuned number.
import { cadence, changeThresholds, coupling } from "./footage-coupling.mjs";
import { coResidentDistances, identitySweep, likenessThreshold } from "./footage-likeness.mjs";
import { episodes, histogram, quantile, scoreRule, settle, transitions } from "./footage-rules.mjs";
import { otsu } from "./footage-state.mjs";

export const BATTERY_DEFAULTS = {
  hold: 3, // frames a state must persist to count as settled
  windowS: 0.75, // "at the same moment" — a match animation resolves inside this
  sweep: [8, 12, 16, 20, 26, 32], // likeness thresholds the identity rules are swept over
  minStates: 20, // below this there is not enough settled state to infer anything from
};

export function inferRules(trace, opts = {}) {
  const cfg = { ...BATTERY_DEFAULTS, ...opts };
  const eps = episodes(trace.frames);
  if (eps.length === 0) return { ok: false, reason: "no in-play episodes in the trace" };
  const perEp = eps.map((e) => settle(e, cfg.hold));
  const states = perEp.flat();
  if (states.length < cfg.minStates)
    return { ok: false, reason: `only ${states.length} settled states` };

  // The likeness threshold comes from the split-half same-item distribution, and its
  // VALLEY DEPTH is the gate: if that population has no floor in it, appearance is
  // not measurable on this footage and every identity rule must say so rather than
  // run on a threshold picked out of a single hump.
  const co = coResidentDistances(states);
  const halves = likenessThreshold(eps);
  const split = otsu(halves);
  const likenessOk = split.ok && split.valleyDepth >= 0.6 && halves.length >= 30;
  const likeness = likenessOk ? Number(split.threshold.toFixed(1)) : null;
  const likenessRefusal = likenessOk
    ? null
    : `appearance is not measurable on this footage: ${halves.length} same-item observations, valley depth ${split.valleyDepth?.toFixed?.(3) ?? "n/a"}`;
  const trs = perEp.flatMap((s) => transitions(s, likeness ?? 20));
  const occ = states.map((s) => s.filled.length);
  const maxOcc = Math.max(...occ);
  const deps = trs.filter((t) => t.departed.length > 0);
  const arrs = trs.filter((t) => t.arrived.length > 0);
  const rules = [];

  // 1. Is there a bound? Two independent readings — the most ever held at once, and
  //    how many item pitches fit inside the container's own borders — and the rule
  //    is only claimed when they corroborate.
  const cap = trace.capacity ?? { ok: false, reason: "no container reading in the trace" };
  const atMax = states.filter((s) => s.filled.length === maxOcc);
  const arrivalsFromMax = trs.filter((t) => t.before === maxOcc && t.arrived.length > 0);
  rules.push(
    scoreRule({
      id: "capacity-bound",
      statement: `the region holds at most ${maxOcc} items`,
      confirm: cap.agreement === "corroborated" ? states.length : 0,
      contradict: 0,
      undecidable:
        cap.ok && cap.agreement === "corroborated"
          ? null
          : `the two capacity readings do not corroborate (${cap.reason ?? cap.evidence ?? "container not measured"})`,
      evidence: {
        occupancyHistogram: histogram(occ),
        settledStatesAtMax: atMax.length,
        arrivalsWhileFull: arrivalsFromMax.length,
        readings: cap.ok
          ? { observedMax: cap.observedMax, byContainerWidth: cap.byWidth, note: cap.evidence }
          : cap,
      },
    }),
  );

  // 2a/2b. The step sizes of the occupancy itself. These are the load-bearing rules:
  //        they need no identity matching at all, so a descriptor that fails to
  //        re-recognise an item across a re-sort cannot corrupt them. The
  //        identity-based version below then corroborates or dissents.
  const downs = trs.filter((t) => t.after < t.before).map((t) => t.before - t.after);
  const ups = trs.filter((t) => t.after > t.before).map((t) => t.after - t.before);
  const modalDown = Number(
    Object.entries(histogram(downs)).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0,
  );
  rules.push(
    scoreRule({
      id: "occupancy-decrease-step",
      statement: `the region's occupancy only ever falls by exactly ${modalDown} at a time`,
      confirm: downs.filter((d) => d === modalDown).length,
      contradict: downs.filter((d) => d !== modalDown).length,
      evidence: { decreaseHistogram: histogram(downs) },
    }),
  );
  rules.push(
    scoreRule({
      id: "occupancy-increase-step",
      statement: "the region's occupancy only ever rises by 1 at a time",
      confirm: ups.filter((d) => d === 1).length,
      contradict: ups.filter((d) => d !== 1).length,
      evidence: {
        increaseHistogram: histogram(ups),
        note: "steps above 1 are consistent with two arrivals inside one settling window, not with a multi-item arrival; the trace cannot separate the two",
      },
    }),
  );

  // 2c. Do items leave in groups of a fixed size?
  const depSizes = deps.map((t) => t.departed.length);
  const sizeHist = histogram(depSizes);
  const modalSize = Number(Object.entries(sizeHist).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0);
  rules.push(
    scoreRule({
      id: "departure-size",
      statement: `items leave the region in groups of exactly ${modalSize}`,
      confirm: sizeHist[modalSize] ?? 0,
      contradict: depSizes.length - (sizeHist[modalSize] ?? 0),
      evidence: { departureSizeHistogram: sizeHist, departures: deps.length },
    }),
  );

  // 3. Must something arrive for something to leave?
  let depWithArr = 0;
  for (const t of deps) {
    const prior = trs.filter(
      (u) => u.atS <= t.atS && u.atS >= t.atS - cfg.windowS && u.arrived.length > 0,
    );
    if (t.arrived.length > 0 || prior.length) depWithArr++;
  }
  rules.push(
    scoreRule({
      id: "departure-follows-arrival",
      statement: `every departure is preceded within ${cfg.windowS}s by an arrival`,
      confirm: depWithArr,
      contradict: deps.length - depWithArr,
      evidence: { departures: deps.length, windowS: cfg.windowS },
    }),
  );

  // 4. Where do arrivals come from?
  const playId = trace.components.find((c) => c.type === "play-area")?.id;
  const boardMoves = playId ? arrs.filter((t) => (t.compDelta?.[playId] ?? 0) > 0).length : null;
  rules.push(
    scoreRule({
      id: "arrival-from-play-area",
      statement: "every arrival coincides with a change in the play area",
      confirm: boardMoves ?? 0,
      contradict: boardMoves === null ? 0 : arrs.length - boardMoves,
      undecidable: playId ? null : "the trace carries no play-area component to compare against",
      evidence: { arrivals: arrs.length, playArea: playId },
    }),
  );

  // 5-7. Identity rules, swept. A verdict that survives the sweep is a finding; one
  //      that flips with the threshold is reported as exactly that.
  const sweep = [...new Set([...cfg.sweep, ...(likeness ? [likeness] : [])])].sort((a, b) => a - b);
  const identity = identitySweep({
    sweep,
    states,
    transitions: trs,
    departures: deps,
    step: modalDown,
    windowS: cfg.windowS,
  });
  const base =
    identity.find((s) => s.threshold === likeness) ?? identity[Math.floor(sweep.length / 2)];
  const alikeVerdicts = identity.map((s) =>
    s.departureGroupsAlike.total >= 8 &&
    s.departureGroupsAlike.alike / s.departureGroupsAlike.total >= 0.9
      ? "supported"
      : "not",
  );
  rules.push(
    scoreRule({
      id: "departures-are-alike",
      statement: "the items that leave together look alike",
      confirm: base.departureGroupsAlike.alike,
      contradict: base.departureGroupsAlike.total - base.departureGroupsAlike.alike,
      undecidable:
        likenessRefusal ||
        (base.departureGroupsAlike.total < 8
          ? `only ${base.departureGroupsAlike.total} multi-item departures were observed`
          : new Set(alikeVerdicts).size > 1
            ? `the verdict flips across the likeness sweep (${sweep.join("/")}): ${alikeVerdicts.join("/")}`
            : null),
      evidence: { likenessThreshold: likeness, sweep: identity },
    }),
  );
  rules.push(
    scoreRule({
      id: "likeness-is-sufficient",
      statement: `${modalDown} alike items present in the region always resolves into a departure within ${cfg.windowS}s`,
      confirm: base.sufficiency.confirm,
      contradict: base.sufficiency.contradict,
      undecidable: likenessRefusal,
      evidence: { likenessThreshold: likeness, sweep: identity.map((s) => s.sufficiency) },
    }),
  );
  rules.push(
    scoreRule({
      id: "likeness-is-necessary",
      statement: "a departure only happens when that many alike items were present just before it",
      confirm: base.necessity.confirm,
      contradict: base.necessity.contradict,
      undecidable: likenessRefusal,
      evidence: { likenessThreshold: likeness, sweep: identity.map((s) => s.necessity) },
    }),
  );

  // 8. Packing: are items always against the origin with no gaps?
  const packed = states.filter((s) => s.filled.every((v, k) => v === k)).length;
  rules.push(
    scoreRule({
      id: "items-packed-against-origin",
      statement: "items always sit packed against the region's origin with no gaps",
      confirm: packed,
      contradict: states.length - packed,
      evidence: { settledStates: states.length },
    }),
  );

  // 9. Coupling, and whether anything beats on its own.
  const inPlayFrames = trace.frames.filter((f) => f.inPlay);
  const thr = changeThresholds(inPlayFrames, trace.components);
  const couplingReport = coupling(trs, trace.components, thr);
  const cadenceReport = cadence(trace.frames, trace.components, thr);
  const beating = cadenceReport.filter((c) => c.verdict === "steady beat — time-driven");
  rules.push(
    scoreRule({
      id: "no-time-driven-element",
      statement: "nothing on the screen advances on a clock while the region holds still",
      confirm: cadenceReport.filter((c) => c.verdict === "no steady beat").length,
      contradict: beating.length,
      minSupport: trace.components.length,
      evidence: { cadence: cadenceReport },
    }),
  );

  // 10. The bound's consequence — the question the clip most plausibly cannot settle.
  const endOcc = perEp
    .filter((s) => s.length)
    .map((s) => ({ endS: s[s.length - 1].endS, occupancy: s[s.length - 1].filled.length }));
  const fullAtEnd = endOcc.filter((e) => e.occupancy === maxOcc).length;
  rules.push(
    scoreRule({
      id: "overflow-consequence",
      statement: `filling the region past ${maxOcc} ends the round`,
      undecidable: `the region was never observed above ${maxOcc}, so the clip contains no instance of the situation this rule is about; ${fullAtEnd} of ${endOcc.length} gameplay episodes ended while the region held ${maxOcc}`,
      evidence: { episodeEndOccupancy: endOcc, settledStatesAtMax: atMax.length },
    }),
  );

  return {
    ok: true,
    phase: "rule-inference",
    video: trace.video,
    calibration: {
      settledStates: states.length,
      transitions: trs.length,
      episodes: eps.length,
      likenessThreshold: likeness,
      likenessSeparation: split.ok ? Number(split.separation.toFixed(3)) : null,
      likenessValleyDepth: split.ok ? Number(split.valleyDepth.toFixed(3)) : null,
      sameItemObservations: halves.length,
      coResidentPairs: co.length,
      coResidentQuantiles: {
        p10: quantile(co, 0.1),
        p50: quantile(co, 0.5),
        p90: quantile(co, 0.9),
      },
      windowS: cfg.windowS,
      holdFrames: cfg.hold,
    },
    rules,
    coupling: couplingReport,
    cadence: cadenceReport,
    inferredAt: new Date().toISOString(),
  };
}
