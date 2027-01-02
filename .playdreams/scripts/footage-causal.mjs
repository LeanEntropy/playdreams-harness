// footage-causal — the CAUSAL half of the visual-analysis phase, and the part that
// actually identifies a component. A bounding box says where something is; only its
// behaviour over time says what it is.
//
// THE FOUR QUESTIONS, straight from the algorithm this phase implements:
//   - does it change on its own, with no player action?          -> a timer
//   - does it change only after a match?                         -> a score / counter
//   - does it fill when a tile leaves the board?                 -> the tray / shelf
//   - does it never change?                                      -> static chrome
//
// WHY THE TIMER TEST IS NOT A CORRELATION. The obvious test — "what share of this
// component's changes had no action nearby" — collapses on a real clip: the
// reference footage has a match roughly every second, so EVERY timestamp is near an
// action and every component scores as action-driven. A correlation that cannot
// come out the other way is not evidence. So autonomy is measured where it is
// actually decidable: inside IDLE WINDOWS, stretches with no board action at all. A
// timer keeps ticking through them; a score does not. And when a clip contains too
// little idle time, the test returns UNDETERMINED — which is a different claim from
// "there is no timer", and is reported as one.
//
// WHAT THIS MODULE REFUSES TO DO. It never returns a confident label with nothing
// behind it. A component whose evidence does not separate the hypotheses comes back
// `unknown` with the numbers that failed to decide it, and a type that was LOOKED
// FOR AND NOT FOUND is recorded as an explicit absence — because shipping a timer
// the reference game does not have is exactly the failure this phase exists to
// prevent. Pure functions over series; no I/O.

export const CAUSAL_DEFAULTS = {
  windowS: 0.6, // how close a change must be to an action to count as caused by it
  diffTol: 4, // % of a box's mask pixels that must change to count as a change
  inkTolFrac: 0.06, // structural-occupancy step, as a fraction of the box's max
  minIdleS: 1.6, // a stretch with no action at least this long is an idle window
  minTotalIdleS: 6, // less total idle time than this and the timer test is undecidable
  minTimerEvents: 5,
  timerIdleShare: 0.5, // a timer keeps changing in idle time at >= this share of its overall rate
  timerCv: 0.5, // and its inter-change intervals are this regular
  timerMaxIntervalS: 3,
  readoutCoincidence: 0.65,
  readoutResponse: 0.3, // ...and it must answer this share of the board's actions
  staticRate: 0.05, // change in fewer than this share of intervals = effectively static
  settleS: 1, // how long after a change to ask whether it stuck
  transientShare: 0.7, // this share of changes undone = things pass over it, it holds nothing
  fillCoincidence: 0.5,
  playAreaMinArea: 0.15, // fraction of the screen
  playAreaMinRate: 0.25, // fraction of frame intervals in which it changes
};

// Times at which a series steps by more than `tol`, split by direction.
export function stepEvents(series, key, tol) {
  const up = [];
  const down = [];
  for (let i = 1; i < series.length; i++) {
    const d = series[i][key] - series[i - 1][key];
    if (d > tol) up.push(series[i].atS);
    else if (d < -tol) down.push(series[i].atS);
  }
  return { up, down, all: [...up, ...down].sort((a, b) => a - b) };
}

// Fraction of `events` with at least one `refs` entry within +/- windowS. `before`
// restricts the window to refs that PRECEDE the event, which is what "fills after a
// tile leaves the board" means — causality has a direction.
export function coincidence(events, refs, { windowS, before = false } = {}) {
  if (!events.length) return { fraction: 0, matched: 0, total: 0 };
  let matched = 0;
  for (const t of events)
    if (
      refs.some((r) => (before ? t - r >= -0.05 && t - r <= windowS : Math.abs(t - r) <= windowS))
    )
      matched++;
  return { fraction: Number((matched / events.length).toFixed(3)), matched, total: events.length };
}

// Stretches of the clip with NO action event — where "does it change on its own" is
// a question the footage can actually answer.
export function idleWindows(
  actionEvents,
  { startS = 0, endS, minIdleS = CAUSAL_DEFAULTS.minIdleS } = {},
) {
  const marks = [startS, ...[...actionEvents].sort((a, b) => a - b), endS];
  const out = [];
  for (let i = 1; i < marks.length; i++)
    if (marks[i] - marks[i - 1] >= minIdleS) out.push({ from: marks[i - 1], to: marks[i] });
  return out;
}

const inWindows = (t, wins) => wins.some((w) => t > w.from && t < w.to);

// Does it keep changing when nothing is happening? `decidable` is false when the
// clip simply never stands still long enough to ask.
export function idleAutonomy(
  changes,
  idles,
  { totalS, minTotalIdleS = CAUSAL_DEFAULTS.minTotalIdleS } = {},
) {
  const idleS = idles.reduce((a, w) => a + (w.to - w.from), 0);
  const inIdle = changes.filter((t) => inWindows(t, idles)).length;
  const overallRate = totalS > 0 ? changes.length / totalS : 0;
  const idleRate = idleS > 0 ? inIdle / idleS : 0;
  return {
    decidable: idleS >= minTotalIdleS,
    idleS: Number(idleS.toFixed(2)),
    changesInIdle: inIdle,
    idleRatePerS: Number(idleRate.toFixed(3)),
    overallRatePerS: Number(overallRate.toFixed(3)),
    share: overallRate > 0 ? Number((idleRate / overallRate).toFixed(3)) : 0,
  };
}

// DID THE CHANGE STICK? A readout takes a new value and keeps it; a particle burst
// or a flying tile crossing a button restores the pixels underneath a moment later.
// Without this, anything a game's juice sweeps across scores as "changes whenever
// the player acts" and gets called a readout — measured, it typed the reference
// game's BACK BUTTON as a score.
export function transience(series, key, { settleS, tol, fps }) {
  const k = Math.max(1, Math.round(settleS * fps));
  // The baseline is the MEDIAN of the preceding window, not the single previous
  // sample. With one sample, the moment an overlay clears is itself a "change"
  // measured against the overlay — so a spike scores half transient and half
  // permanent, and the test cancels itself out.
  const median = (i) => {
    const w = series.slice(Math.max(0, i - k), i).map((s) => s[key]);
    if (!w.length) return series[i][key];
    return w.sort((a, b) => a - b)[w.length >> 1];
  };
  let changes = 0;
  let undone = 0;
  for (let i = 1; i < series.length; i++) {
    if (Math.abs(series[i][key] - series[i - 1][key]) <= tol) continue;
    const after = series[i + k];
    if (!after) continue;
    const base = median(i);
    changes++;
    if (Math.abs(after[key] - base) <= tol) undone++;
  }
  return { changes, undone, share: changes ? Number((undone / changes).toFixed(3)) : 0 };
}

// Regularity of an event train. `cv` (sd/mean of the intervals) is half the timer
// discriminator: a countdown ticks on a metronome, a score does not.
export function cadence(events) {
  if (events.length < 3) return { meanIntervalS: null, cv: null, n: events.length };
  const gaps = [];
  for (let i = 1; i < events.length; i++) gaps.push(events[i] - events[i - 1]);
  const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  const sd = Math.sqrt(gaps.reduce((a, g) => a + (g - mean) ** 2, 0) / gaps.length);
  return {
    meanIntervalS: Number(mean.toFixed(3)),
    cv: mean > 0 ? Number((sd / mean).toFixed(3)) : null,
    n: events.length,
  };
}

// Every derived signal for one component, in one place, so a verdict and its
// evidence are computed from the same numbers.
export function componentSignals(comp, ctx) {
  const cfg = { ...CAUSAL_DEFAULTS, ...(ctx.opts ?? {}) };
  const maxInk = Math.max(1, ...comp.series.map((s) => s.ink));
  const inkEv = stepEvents(comp.series, "ink", Math.max(3, maxInk * cfg.inkTolFrac));
  const diffEv = comp.series.filter((s, i) => i > 0 && s.diff > cfg.diffTol).map((s) => s.atS);
  const changes = [...new Set([...inkEv.all, ...diffEv])].sort((a, b) => a - b);
  const act = coincidence(changes, ctx.actionEvents ?? [], { windowS: cfg.windowS });
  // The CONVERSE correlation, and the one that separates a readout from a button:
  // "most of my changes happen near an action" is true of anything that twitches
  // occasionally; "I answer most of the board's actions" is true only of a readout.
  const resp = coincidence(ctx.actionEvents ?? [], changes, { windowS: cfg.windowS });
  const fill = coincidence(inkEv.up, ctx.clearEvents ?? [], { windowS: cfg.windowS, before: true });
  const spanS = Math.max(0.001, (comp.series.at(-1)?.atS ?? 0) - (comp.series[0]?.atS ?? 0));
  const fps = ctx.fps ?? 5;
  const trans = transience(comp.series, "ink", {
    settleS: cfg.settleS,
    tol: Math.max(3, maxInk * cfg.inkTolFrac),
    fps,
  });
  return {
    changeCount: changes.length,
    changeRate: Number((changes.length / Math.max(1, comp.series.length - 1)).toFixed(3)),
    actionCoincidence: act.fraction,
    actionResponse: resp.fraction,
    idle: idleAutonomy(changes, ctx.idles ?? [], {
      totalS: spanS,
      minTotalIdleS: cfg.minTotalIdleS,
    }),
    cadence: cadence(changes),
    transient: trans,
    gainCount: inkEv.up.length,
    fillAfterClear: fill.fraction,
    inkRange: { min: Math.min(...comp.series.map((s) => s.ink)), max: maxInk },
    observedFrames: comp.series.length,
  };
}

const clamp01 = (v) => Number(Math.max(0, Math.min(1, v)).toFixed(2));

// The typed guess. Rules are ORDERED and each states the evidence that fired it;
// anything reaching the end is `unknown`, never a plausible-sounding guess.
// `suppress` lets a caller retract a rule whose CONFIRMATION failed — the tray rule
// fires on causality and is only kept if the component turns out to be countable.
export function classifyComponent(comp, sig, ctx = {}) {
  const cfg = { ...CAUSAL_DEFAULTS, ...(ctx.opts ?? {}) };
  const suppress = new Set(ctx.suppress ?? []);
  const areaFrac = comp.box.w * comp.box.h;
  if (comp.isPlayArea || (areaFrac >= cfg.playAreaMinArea && sig.changeRate >= cfg.playAreaMinRate))
    return {
      type: "play-area",
      confidence: clamp01(0.55 + 0.4 * Math.min(1, sig.changeRate * 2)),
      evidence: `covers ${(areaFrac * 100).toFixed(0)}% of the screen and changes structurally in ${(sig.changeRate * 100).toFixed(0)}% of frame intervals`,
    };
  if (
    !suppress.has("timer") &&
    sig.changeCount >= cfg.minTimerEvents &&
    sig.idle.decidable &&
    sig.idle.share >= cfg.timerIdleShare &&
    sig.idle.changesInIdle >= 2 &&
    sig.cadence.cv != null &&
    sig.cadence.cv <= cfg.timerCv &&
    sig.cadence.meanIntervalS <= cfg.timerMaxIntervalS
  )
    return {
      type: "timer",
      confidence: clamp01(0.4 + 0.35 * Math.min(1, sig.idle.share) + 0.25 * (1 - sig.cadence.cv)),
      evidence: `changed ${sig.idle.changesInIdle}x during ${sig.idle.idleS}s of action-free time (${(sig.idle.share * 100).toFixed(0)}% of its overall rate), every ${sig.cadence.meanIntervalS}s (cv ${sig.cadence.cv})`,
    };
  if (
    !suppress.has("tray-shelf") &&
    sig.gainCount >= 2 &&
    sig.fillAfterClear >= cfg.fillCoincidence
  )
    return {
      type: "tray-shelf",
      confidence: clamp01(0.3 + 0.4 * sig.fillAfterClear + (comp.slots?.count ? 0.2 : 0)),
      evidence: `gained content ${sig.gainCount}x, ${(sig.fillAfterClear * 100).toFixed(0)}% of those within ${cfg.windowS}s AFTER a tile left the board${comp.slots?.count ? `; holds ${comp.slots.count} items` : ""}`,
    };
  if (sig.transient.changes >= 4 && sig.transient.share >= cfg.transientShare)
    return {
      type: "static-chrome",
      confidence: clamp01(0.4 + 0.4 * sig.transient.share),
      evidence: `holds no state of its own: ${sig.transient.undone} of its ${sig.transient.changes} content changes were undone within ${cfg.settleS}s (${(sig.transient.share * 100).toFixed(0)}%) — effects pass over it, it does not change`,
    };
  if (
    sig.changeCount >= 2 &&
    sig.actionCoincidence >= cfg.readoutCoincidence &&
    sig.actionResponse >= cfg.readoutResponse
  )
    return {
      type: "action-driven-readout",
      confidence: clamp01(
        0.25 +
          0.35 * sig.actionCoincidence +
          0.3 * sig.actionResponse -
          (sig.idle.decidable ? 0.3 * sig.idle.share : 0.1),
      ),
      evidence: `${sig.changeCount} changes, ${(sig.actionCoincidence * 100).toFixed(0)}% within ${cfg.windowS}s of a board action, and it answered ${(sig.actionResponse * 100).toFixed(0)}% of the board's actions; ${sig.idle.decidable ? `only ${sig.idle.changesInIdle} changes during ${sig.idle.idleS}s of action-free time` : "idle-time behaviour undetermined"}`,
    };
  if (sig.changeCount === 0)
    return {
      type: "static-chrome",
      confidence: clamp01(0.5 + 0.45 * Math.min(1, sig.observedFrames / 60)),
      evidence: `never changed structurally across ${sig.observedFrames} sampled frames`,
    };
  if (sig.changeRate <= cfg.staticRate && sig.actionResponse < cfg.readoutResponse)
    return {
      type: "static-chrome",
      confidence: clamp01(
        0.35 +
          0.35 * (1 - sig.changeRate / cfg.staticRate) +
          0.2 * Math.min(1, sig.observedFrames / 60),
      ),
      evidence: `held its content: changed in only ${(sig.changeRate * 100).toFixed(1)}% of ${sig.observedFrames} frame intervals and answered just ${(sig.actionResponse * 100).toFixed(0)}% of the board's actions`,
    };
  return {
    type: "unknown",
    confidence: clamp01(0.15 + 0.1 * Math.min(1, sig.changeCount / 10)),
    evidence: `${sig.changeCount} changes, ${(sig.actionCoincidence * 100).toFixed(0)}% action-coincident, cadence cv ${sig.cadence.cv ?? "n/a"} — no rule separated it`,
  };
}

export const centreX = (c) => c.box.x + c.box.w / 2;
export const centreY = (c) => c.box.y + c.box.h / 2;

// MIRROR SYMMETRY is a layout fact, and it is recorded for every compact component
// whether or not the causal typing agreed with it. That separation matters: the
// reference game's two top-corner buttons flank the score at the same height, and
// the phase must be able to say so even when one of them fails the "never changes"
// test because the game's particle effects sweep across it. So the pair is always
// annotated; the `button` TYPE is only awarded when both halves are also static —
// symmetry alone is geometry, not identity.
export function markMirrorPairs(components, { xTol = 0.06, yTol = 0.05, maxArea = 0.04 } = {}) {
  const ratio = (c) => c.box.w / Math.max(1e-6, c.box.h);
  const cands = components.filter(
    (c) =>
      c.type !== "play-area" && c.box.w * c.box.h <= maxArea && ratio(c) > 0.35 && ratio(c) < 3,
  );
  for (let i = 0; i < cands.length; i++) {
    const a = cands[i];
    if (a.mirrorOf) continue;
    for (let j = i + 1; j < cands.length; j++) {
      const b = cands[j];
      if (b.mirrorOf) continue;
      if (Math.abs(centreX(a) + centreX(b) - 1) > xTol) continue;
      if (Math.abs(centreY(a) - centreY(b)) > yTol) continue;
      a.mirrorOf = b.id;
      b.mirrorOf = a.id;
      const bothStatic = a.type === "static-chrome" && b.type === "static-chrome";
      for (const [x, y] of [
        [a, b],
        [b, a],
      ]) {
        x.symmetry = `mirrored about the screen centre line by ${y.id}, at the same height`;
        if (bothStatic) {
          x.type = "button";
          x.evidence = `${x.evidence}; ${x.symmetry}`;
          x.confidence = clamp01(Math.min(a.confidence, b.confidence) + 0.1);
        }
      }
      break;
    }
  }
  return components;
}

// Every type the phase LOOKS FOR, so that not finding one is a finding.
export const EXPECTED_TYPES = [
  "play-area",
  "timer",
  "tray-shelf",
  "action-driven-readout",
  "button",
];

// Absences, with the evidence that made them absences. The timer gets its near-miss
// spelled out and, crucially, distinguishes ABSENT from UNDETERMINED — "there is no
// timer" is the single claim this phase most needs to be able to defend.
export function findAbsences(components, expected = EXPECTED_TYPES) {
  const present = new Set(components.map((c) => c.type));
  const out = [];
  for (const type of expected) {
    if (present.has(type)) continue;
    if (type === "button") {
      const pairs = components.filter((c) => c.mirrorOf);
      out.push({
        type,
        found: false,
        evidence: pairs.length
          ? `${pairs.length / 2} mirrored pair(s) sit at the same height on opposite sides of the centre line (${pairs.map((c) => c.id).join(", ")}), but not both halves of any pair held their content, so none is CALLED a button — the symmetry is recorded on each component`
          : "no two compact components were mirrored about the screen centre line at the same height",
      });
      continue;
    }
    if (type !== "timer") {
      out.push({ type, found: false, evidence: `no component matched the ${type} rule` });
      continue;
    }
    const scored = components
      .filter((c) => c.signals?.changeCount)
      .map((c) => ({
        id: c.id,
        idle: c.signals.idle,
        cv: c.signals.cadence.cv,
        n: c.signals.changeCount,
      }))
      .sort((p, q) => q.idle.share - p.idle.share);
    const best = scored[0];
    if (!best) {
      out.push({
        type,
        found: false,
        evidence: "no component changed at all outside the play area",
      });
      continue;
    }
    out.push(
      best.idle.decidable
        ? {
            type,
            found: false,
            evidence: `across ${best.idle.idleS}s of action-free time no component kept changing on a regular cadence; closest was ${best.id} (${best.n} changes, ${best.idle.changesInIdle} of them idle = ${(best.idle.share * 100).toFixed(0)}% of its rate, cadence cv ${best.cv ?? "n/a"})`,
          }
        : {
            type,
            found: false,
            undetermined: true,
            evidence: `the clip never stood still long enough to test autonomy (only ${best.idle.idleS}s of action-free time, ${CAUSAL_DEFAULTS.minTotalIdleS}s needed) — absence of a timer is NOT established`,
          },
    );
  }
  return out;
}
