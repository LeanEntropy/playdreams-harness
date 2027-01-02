// layout-match — pairing two independently-analysed screens, component by component.
//
// WHY PAIRING IS THE HARD PART. Both sides come out of footage-reference-layout,
// so both are lists of normalized boxes with a behavioural type. Nothing links a
// reference component to a build one: the ids are per-run and mean nothing across
// runs. So the pairing has to be recovered from geometry, and it has to be recovered
// in a way that does not silently invent agreement.
//
// THE RULE. Cost is centre distance plus a size term, with a SMALL penalty for a
// type disagreement — small on purpose. Type must be able to BREAK A TIE without
// being able to force a split: gating on type would turn one mis-typed component
// into a "missing" and an "extra" at the same coordinates, which reads as two gaps
// where there is one. Pairs are taken greedily from cheapest, and anything past
// maxCost is left unpaired rather than forced into a partner.
//
// Pure functions, no I/O.

export const MATCH_DEFAULTS = {
  maxCost: 0.3, // beyond this, two boxes are not the same element
  typePenalty: 0.06, // enough to break a tie, never enough to force a split
  sizeWeight: 0.5,
  posTol: 0.05, // normalized position delta that counts as "the same place"
};

export const centre = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

// Behavioural types the analyser can award, grouped by what they mean STRUCTURALLY.
// `button` is `static-chrome` that also happened to be mirrored, so the two are one
// class: a build whose corner buttons win the mirror award and a reference whose
// buttons did not are the same layout, and the diff must not claim otherwise.
export const TYPE_CLASS = {
  "play-area": "play",
  "tray-shelf": "shelf",
  timer: "timer",
  "action-driven-readout": "readout",
  "static-chrome": "chrome",
  button: "chrome",
  unknown: "unknown",
};

export const classOf = (t) => TYPE_CLASS[t] ?? "unknown";

export function pairCost(a, b, opts = {}) {
  const cfg = { ...MATCH_DEFAULTS, ...opts };
  const ca = centre(a.box);
  const cb = centre(b.box);
  const dist = Math.hypot(ca.x - cb.x, ca.y - cb.y);
  const size = Math.abs(a.box.w - b.box.w) + Math.abs(a.box.h - b.box.h);
  const typed = classOf(a.type) === classOf(b.type) ? 0 : cfg.typePenalty;
  return Number((dist + cfg.sizeWeight * size + typed).toFixed(4));
}

// Greedy assignment from the cheapest pair up. Deterministic: ties break on the
// reference index then the build index, so two runs over the same input pair the
// same way and a gap count is reproducible.
export function matchComponents(refComps, buildComps, opts = {}) {
  const cfg = { ...MATCH_DEFAULTS, ...opts };
  const cands = [];
  refComps.forEach((r, i) => {
    buildComps.forEach((b, j) => {
      const cost = pairCost(r, b, cfg);
      if (cost <= cfg.maxCost) cands.push({ i, j, cost });
    });
  });
  cands.sort((p, q) => p.cost - q.cost || p.i - q.i || p.j - q.j);
  const usedRef = new Set();
  const usedBuild = new Set();
  const pairs = [];
  for (const c of cands) {
    if (usedRef.has(c.i) || usedBuild.has(c.j)) continue;
    usedRef.add(c.i);
    usedBuild.add(c.j);
    pairs.push({ reference: refComps[c.i], build: buildComps[c.j], cost: c.cost });
  }
  const leftRef = refComps.filter((_, i) => !usedRef.has(i));
  const leftBuild = buildComps.filter((_, j) => !usedBuild.has(j));
  const anchored = anchorByUniqueType(leftRef, leftBuild);
  return {
    pairs: [...pairs, ...anchored.pairs],
    unmatchedReference: anchored.unmatchedReference,
    unmatchedBuild: anchored.unmatchedBuild,
  };
}

// SECOND PASS — identity by behaviour when geometry has given up. If exactly one
// unpaired component on each side behaves the same way, they are the same element in
// the wrong place, and saying so ("the shelf moved 0.55 down the screen") is worth
// far more to whoever fixes it than "a shelf is missing AND an unexpected shelf
// exists". Only fires on a type that is unique on BOTH sides, so it can never
// scramble two candidates; the pair carries `anchoredBy: "type"` so the report never
// pretends geometry found it.
export function anchorByUniqueType(refComps, buildComps) {
  const only = (list, t) => list.filter((c) => c.type === t);
  const usedRef = new Set();
  const usedBuild = new Set();
  const pairs = [];
  for (const type of new Set(refComps.map((c) => c.type))) {
    if (type === "unknown") continue; // "unknown" is not a behaviour, it is a refusal
    const r = only(refComps, type);
    const b = only(buildComps, type);
    if (r.length !== 1 || b.length !== 1) continue;
    usedRef.add(r[0]);
    usedBuild.add(b[0]);
    pairs.push({ reference: r[0], build: b[0], cost: pairCost(r[0], b[0]), anchoredBy: "type" });
  }
  return {
    pairs,
    unmatchedReference: refComps.filter((c) => !usedRef.has(c)),
    unmatchedBuild: buildComps.filter((c) => !usedBuild.has(c)),
  };
}

// The delta a fix is actually steered by: per-axis, in the same normalized space the
// reference is expressed in, so "move it up by 0.62" is directly actionable.
export function boxDelta(refBox, buildBox) {
  const cr = centre(refBox);
  const cb = centre(buildBox);
  return {
    dx: Number((cb.x - cr.x).toFixed(4)),
    dy: Number((cb.y - cr.y).toFixed(4)),
    dw: Number((buildBox.w - refBox.w).toFixed(4)),
    dh: Number((buildBox.h - refBox.h).toFixed(4)),
    centreDist: Number(Math.hypot(cb.x - cr.x, cb.y - cr.y).toFixed(4)),
  };
}

// Vertical stacking, checked as a RELATION rather than a coordinate. "The shelf sits
// below the score and above the board" survives a device with a different aspect
// ratio; "the shelf's centre is at y=0.144" does not. Both are reported, because a
// build can satisfy the ordering and still put everything in the wrong half.
export function orderInversions(pairs, { yTol = 0.02 } = {}) {
  const out = [];
  for (let i = 0; i < pairs.length; i++) {
    for (let j = i + 1; j < pairs.length; j++) {
      const a = pairs[i];
      const b = pairs[j];
      const refA = centre(a.reference.box).y;
      const refB = centre(b.reference.box).y;
      if (Math.abs(refA - refB) <= yTol) continue; // reference does not order them
      const bldA = centre(a.build.box).y;
      const bldB = centre(b.build.box).y;
      if (Math.abs(bldA - bldB) <= yTol) continue; // build does not order them either
      if (refA < refB === bldA < bldB) continue;
      out.push({
        above: refA < refB ? a : b,
        below: refA < refB ? b : a,
      });
    }
  }
  return out;
}

// Mirror pairs are counted from the recorded symmetry, NOT from the awarded type.
// The reference analyser deliberately annotates a mirrored pair even when it refuses
// to call it a button, so counting `type === "button"` would report the reference
// game's two top-corner buttons as absent — which is exactly the kind of false
// finding this diff exists to avoid.
export function mirrorPairCount(comps) {
  return comps.filter((c) => c.mirrorOf).length / 2;
}
