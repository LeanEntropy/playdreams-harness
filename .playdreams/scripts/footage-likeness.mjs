// footage-likeness — everything about what the tracked items LOOK like.
//
// Split out from the transition machinery on purpose. Occupancy counts are cheap and
// reliable; APPEARANCE is neither, and every rule that leans on it inherits a
// threshold that has to be earned. Keeping the two apart is what lets a report say
// "the occupancy step is settled, the appearance test is not" instead of blending a
// hard measurement and a soft one into a single number nobody can take apart.
//
// The threshold here is measured, and is allowed to FAIL: if the same-item
// distribution has no floor in it, appearance is not measurable on that footage and
// the caller is expected to refuse rather than pick something plausible.

export function descDistance(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

// A state's appearance is the PER-CELL MEDIAN over its frames, not the middle
// frame's. A glow sweeping the region, a score popup, the tail of a match animation
// — each moves one frame's descriptor a long way, and a single-frame descriptor
// inherits all of it. The median of a held state is what the state actually looks
// like.
export function medianDesc(run, k) {
  const n = run[0].desc[k].length;
  const out = new Array(n);
  const buf = new Array(run.length);
  for (let c = 0; c < n; c++) {
    for (let r = 0; r < run.length; r++) buf[r] = run[r].desc[k][c];
    const s = [...buf].sort((a, b) => a - b);
    out[c] = s[s.length >> 1];
  }
  return out;
}

export function stateOf(run) {
  const mid = run[Math.floor(run.length / 2)];
  return {
    startS: run[0].tS,
    endS: run[run.length - 1].tS,
    frames: run.length,
    filled: mid.filled,
    desc: mid.filled.map((_, k) => medianDesc(run, k)),
    comp: mid.comp,
    compDelta: run.reduce((acc, f) => {
      for (const [k, v] of Object.entries(f.compDelta)) acc[k] = Math.max(acc[k] ?? 0, v);
      return acc;
    }, {}),
  };
}

// How far apart two observations of THE SAME item are. Measured, not assumed: a
// screen recording jitters, an item is lit differently as a glow sweeps past it, and
// a threshold picked by eye is a threshold picked to get the answer you wanted.
// Consecutive RAW frames with an identical occupancy pattern hold the same items in
// the same places, so pairing them index by index samples exactly this. It has to be
// raw frames: settled states differ from their neighbours by construction, so
// calibrating on those samples nothing at all.
export function sameItemDistances(frames) {
  const out = [];
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1];
    const b = frames[i];
    if (a.filled.join() !== b.filled.join()) continue;
    for (let k = 0; k < a.desc.length && k < b.desc.length; k++)
      out.push(descDistance(a.desc[k], b.desc[k]));
  }
  return out.sort((x, y) => x - y);
}

// The LIKENESS threshold, by split-half. A settled state that held long enough is
// described twice, from its first half and its second, and the distance between the
// two descriptions is how far one unchanged state's appearance drifts. That
// distribution is genuinely two-humped — a low hump where the contents really were
// unchanged, a high one where the region repacked under a constant occupancy — and
// the floor between them is the threshold.
//
// The obvious alternative, splitting the distances between items that sit side by
// side, is the wrong population: it is mostly different-faced pairs, so its split
// lands in the middle of that bulk. Measured on the reference clip it returns 26.8
// with a valley depth of 0.67, against 23.0 at a valley depth of 1.0 here — the
// second number is what says one of the two is measuring a real boundary.
export function likenessThreshold(episodes, { hold = 6 } = {}) {
  const d = [];
  for (const ep of episodes) {
    let run = [];
    const key = (f) => f.filled.join(",");
    const flush = () => {
      if (run.length >= hold) {
        const h = run.length >> 1;
        const a = stateOf(run.slice(0, h));
        const b = stateOf(run.slice(h));
        for (let k = 0; k < a.desc.length && k < b.desc.length; k++)
          d.push(descDistance(a.desc[k], b.desc[k]));
      }
      run = [];
    };
    for (const f of ep) {
      if (run.length && key(run[0]) === key(f)) run.push(f);
      else {
        flush();
        run = [f];
      }
    }
    flush();
  }
  return d.sort((x, y) => x - y);
}

// Match the items of two states by appearance, greedily and best-first. Index is not
// identity — the region repacks when something leaves — so pairing by slot would
// report a departure and an arrival every time the contents shift left.
export function matchStates(a, b, thr) {
  const pairs = [];
  for (let i = 0; i < a.desc.length; i++)
    for (let j = 0; j < b.desc.length; j++) {
      const d = descDistance(a.desc[i], b.desc[j]);
      if (d <= thr) pairs.push({ i, j, d });
    }
  pairs.sort((p, q) => p.d - q.d);
  const usedA = new Set();
  const usedB = new Set();
  const kept = [];
  for (const p of pairs) {
    if (usedA.has(p.i) || usedB.has(p.j)) continue;
    usedA.add(p.i);
    usedB.add(p.j);
    kept.push(p);
  }
  const departed = [];
  for (let i = 0; i < a.desc.length; i++) if (!usedA.has(i)) departed.push(a.desc[i]);
  const arrived = [];
  for (let j = 0; j < b.desc.length; j++) if (!usedB.has(j)) arrived.push(b.desc[j]);
  return { kept: kept.length, departed, arrived };
}

// Pairwise distances between items sitting in the region at the same time.
export function coResidentDistances(states) {
  const out = [];
  for (const s of states)
    for (let i = 0; i < s.desc.length; i++)
      for (let j = i + 1; j < s.desc.length; j++) out.push(descDistance(s.desc[i], s.desc[j]));
  return out.sort((a, b) => a - b);
}

export function alikeGroups(desc, thr) {
  // Largest set of mutually-alike items present, by transitive grouping.
  const parent = desc.map((_, i) => i);
  const find = (i) => {
    if (parent[i] !== i) parent[i] = find(parent[i]);
    return parent[i];
  };
  for (let i = 0; i < desc.length; i++)
    for (let j = i + 1; j < desc.length; j++)
      if (descDistance(desc[i], desc[j]) <= thr) parent[find(i)] = find(j);
  const sizes = new Map();
  for (let i = 0; i < desc.length; i++) {
    const r = find(i);
    sizes.set(r, (sizes.get(r) ?? 0) + 1);
  }
  return [...sizes.values()].sort((a, b) => b - a);
}

export function maxAlike(desc, thr) {
  return desc.length ? alikeGroups(desc, thr)[0] : 0;
}

// Whether every item in a departed set is mutually alike.
export function allAlike(descs, thr) {
  for (let i = 0; i < descs.length; i++)
    for (let j = i + 1; j < descs.length; j++)
      if (descDistance(descs[i], descs[j]) > thr) return false;
  return true;
}

// The identity rules, evaluated across a RANGE of likeness thresholds rather than at
// one. Three questions per threshold: did the items that left together look alike,
// does a group of alike items always resolve into a departure, and does a departure
// always have an alike group behind it. The sweep is the honest part — a verdict that
// only holds at one threshold is a property of the threshold, not of the game.
export function identitySweep({ sweep, states, transitions, departures, step, windowS }) {
  return sweep.map((thr) => {
    const groups = departures.filter((t) => t.departed.length >= 2);
    const alike = groups.filter((t) => allAlike(t.departed, thr)).length;
    let suffOk = 0;
    let suffNo = 0;
    for (let i = 0; i < states.length - 1; i++) {
      if (maxAlike(states[i].desc, thr) < step) continue;
      const next = transitions.find(
        (t) => t.atS > states[i].startS && t.atS <= states[i].endS + windowS,
      );
      if (next && next.before - next.after >= step) suffOk++;
      else suffNo++;
    }
    let necOk = 0;
    let necNo = 0;
    for (const t of departures) {
      if (maxAlike(t.beforeDesc, thr) >= t.departed.length) necOk++;
      else necNo++;
    }
    return {
      threshold: thr,
      departureGroupsAlike: { alike, total: groups.length },
      sufficiency: { confirm: suffOk, contradict: suffNo },
      necessity: { confirm: necOk, contradict: necNo },
    };
  });
}
