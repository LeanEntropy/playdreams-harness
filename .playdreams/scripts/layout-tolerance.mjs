// layout-tolerance — WHAT COUNTS AS THE SAME PLACE, derived rather than chosen.
//
// A diff that reports "0.0374 off" has said nothing until something says whether
// 0.0374 is a defect. Picking a number by feel makes "converged" mean "the list
// looked short", so the threshold is derived from two floors and the LARGER wins.
//
// FLOOR 1 — THE INSTRUMENT'S OWN ERROR. A tolerance tighter than the measurement
// error makes the loop chase noise it can never remove. The error is measurable
// without any ground truth: markMirrorPairs identifies components that ARE mirrored
// about the screen centre line at the same height, so for each such pair
// centreX(a) + centreX(b) should be exactly 1 and centreY(a) - centreY(b) exactly 0.
// Whatever they actually come out as IS the instrument's error — no matching
// assumption, no reference measurement, nothing to argue with. Across the reference
// game's 13 screens that is 12 pairs, and it agrees with the one case the director
// caught by eye: the score box measured with its glow halo and icon fused in, giving
// centre 0.539 for an element the director says is centred — 0.039 out.
//
// FLOOR 2 — PERCEPTUAL RELEVANCE. The standard throughout has been "would a person
// notice". A person reads this screen as horizontal BANDS: a row of chrome, the
// shelf, the board, a row of tools. An element that moves less than half its band's
// height is still in its band and reads as the same layout; one that moves further
// starts crossing into the next, which is when a person says it is somewhere else.
// The smallest band is the shelf, so half its height is the floor.
//
// The maximum is used for the instrument, not a percentile: a percentile would call
// the instrument's own worst honest reading a defect.
//
// SIZE gets its own, looser tolerance from the same pairs, because a box is more
// error-prone than a centre — a halo inflates an edge without moving anything.
// Pure functions over a reference-layout document; no I/O.

export const BAND_MIN_WIDTH = 0.4; // a component this wide is a band, not an element

const centreX = (c) => c.box.x + c.box.w / 2;
const centreY = (c) => c.box.y + c.box.h / 2;
const round = (v) => Number(v.toFixed(4));

// Every deviation-from-perfect-symmetry the document contains.
export function mirrorResiduals(doc) {
  const centre = [];
  const size = [];
  let pairs = 0;
  for (const sc of doc?.screens ?? []) {
    const byId = new Map((sc.components ?? []).map((c) => [c.id, c]));
    const seen = new Set();
    for (const c of sc.components ?? []) {
      if (!c.mirrorOf || seen.has(c.id)) continue;
      const o = byId.get(c.mirrorOf);
      if (!o) continue;
      seen.add(c.id);
      seen.add(o.id);
      pairs++;
      centre.push(Math.abs(centreX(c) + centreX(o) - 1), Math.abs(centreY(c) - centreY(o)));
      size.push(Math.abs(c.box.w - o.box.w), Math.abs(c.box.h - o.box.h));
    }
  }
  return { centre, size, pairs };
}

// Half the height of the smallest structural BAND — the finest horizontal division
// the layout actually has.
export function perceptualFloor(doc, role = "gameplay") {
  // Bands are read off the screen the comparison is ABOUT. Scanning every screen
  // instead pulled a 0.011-tall sliver out of a transient overlay and called it the
  // finest band, which produced a floor of 0.006 — an eighth of the instrument's own
  // error, and nothing a person could see.
  const screens = (doc?.screens ?? []).filter((s) => s.role === role);
  const heights = [];
  for (const sc of screens.length ? screens : (doc?.screens ?? []))
    for (const c of sc.components ?? [])
      if (c.type !== "play-area" && c.box.w >= BAND_MIN_WIDTH) heights.push(c.box.h);
  if (!heights.length) return null;
  const band = Math.min(...heights);
  return { value: round(band / 2), bandHeight: round(band), role };
}

// The two tolerances the diff runs on, with the numbers that produced them.
export function deriveTolerances(doc, role = "gameplay") {
  const res = mirrorResiduals(doc);
  const instrumentCentre = res.centre.length ? round(Math.max(...res.centre)) : null;
  const instrumentSize = res.size.length ? round(Math.max(...res.size)) : null;
  const perceptual = perceptualFloor(doc, role);
  // A document with no symmetric pair and no band cannot derive a threshold, and
  // must say so rather than fall back to a number nobody can defend.
  if (instrumentCentre === null && perceptual === null)
    return {
      ok: false,
      reason:
        "the reference layout contains neither a mirrored pair nor a full-width band, so neither the instrument's error nor the perceptual floor can be measured from it",
    };
  const position = round(Math.max(instrumentCentre ?? 0, perceptual?.value ?? 0));
  const size = round(Math.max(instrumentSize ?? 0, position));
  return {
    ok: true,
    position,
    size,
    instrument: { centreMax: instrumentCentre, sizeMax: instrumentSize, pairs: res.pairs },
    perceptual,
    basis:
      `position tolerance ${position} = max(instrument error ${instrumentCentre}, perceptual floor ${perceptual?.value}); ` +
      `instrument error is the largest deviation from perfect symmetry across ${res.pairs} mirrored pair(s) in the reference itself — ` +
      `a pair the analyser calls symmetric but measures as asymmetric is measuring its own error. ` +
      `Perceptual floor is half the ${perceptual?.bandHeight} height of the smallest structural band on the ${role} screen: ` +
      `an element that moves less than half a band stays in its band and reads as the same layout. ` +
      `Size tolerance ${size} is looser because a box is the more error-prone measurement — a halo inflates an edge without moving the element.`,
  };
}
