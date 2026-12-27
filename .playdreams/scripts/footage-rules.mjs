// footage-rules — deriving RULES from observed state transitions.
//
// A rule is a constraint on what may follow what. So the unit of evidence here is
// never a frame, it is a TRANSITION: the state before, the state after, and what
// else moved at that instant. Everything in this file exists to turn a raw
// per-frame trace into a clean transition stream and to score a claim against it.
//
// THE DISCIPLINE THIS FILE ENFORCES. Every claim carries confirming and
// contradicting counts and a Wilson lower bound, which is deliberately pessimistic
// on small samples: eight-for-eight scores 0.63, not 1.0. A claim whose situation
// the footage never showed comes back UNDECIDABLE with the reason, and that is a
// result, not a gap to fill with a plausible guess. The failure mode this is built
// against is not being wrong — it is being confidently right about a rule the clip
// could not possibly have settled.
//
// Nothing here knows what game this is. It knows there is a region that holds items,
// that items arrive and leave, and that other parts of the screen change. Everything
// about what those items LOOK like lives in footage-likeness.mjs.
import { matchStates, stateOf } from "./footage-likeness.mjs";

// Contiguous runs of in-play frames. A transition across a gap — a popup, an ad, a
// level change — is not a transition of the game state, and reading it as one
// invents an event at every screen boundary.
export function episodes(frames) {
  const out = [];
  let cur = null;
  for (const f of frames) {
    if (f.inPlay) {
      if (!cur) {
        cur = [];
        out.push(cur);
      }
      cur.push(f);
    } else cur = null;
  }
  return out.filter((e) => e.length >= 3);
}

// Debounce the occupancy signal: a state must persist to count. An item in flight
// crosses the region for one or two frames, and without this every animation frame
// reads as an arrival followed by a departure — which would manufacture exactly the
// "items leave one at a time" rule that must be earned, not fabricated.
export function settle(frames, hold = 3) {
  const out = [];
  let run = [];
  const key = (f) => f.filled.join(",");
  for (const f of frames) {
    if (run.length && key(run[0]) === key(f)) run.push(f);
    else {
      if (run.length >= hold) out.push(stateOf(run));
      run = [f];
    }
  }
  if (run.length >= hold) out.push(stateOf(run));
  return out;
}

// The transition stream: one entry per settled state change, carrying what left,
// what came, the occupancy either side, and what else on screen moved.
export function transitions(states, thr) {
  const out = [];
  for (let i = 1; i < states.length; i++) {
    const a = states[i - 1];
    const b = states[i];
    const m = matchStates(a, b, thr);
    out.push({
      atS: b.startS,
      before: a.filled.length,
      after: b.filled.length,
      beforeDesc: a.desc,
      afterDesc: b.desc,
      departed: m.departed,
      arrived: m.arrived,
      kept: m.kept,
      gapS: Number((b.startS - a.endS).toFixed(3)),
      compDelta: b.compDelta,
    });
  }
  return out;
}

// Wilson score lower bound. Chosen over a raw rate because a rule seen to hold three
// times out of three is not a rule yet, and this says so numerically (0.44) instead
// of reporting 1.00 and letting a reader mistake three observations for proof.
export function wilsonLow(k, n, z = 1.96) {
  if (!n) return 0;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return Math.max(0, (c - m) / d);
}

// One scored claim. `confirm`/`contradict` are observation counts; a claim the
// footage never put in a position to test comes back undecidable with the reason.
export function scoreRule({
  id,
  statement,
  confirm = 0,
  contradict = 0,
  evidence,
  minSupport = 8,
  undecidable = null,
}) {
  const support = confirm + contradict;
  // Evidence travels with an undecidable verdict too. A refusal without the numbers
  // behind it cannot be argued with, and "we could not tell, here is exactly what we
  // saw" is the more useful half of this whole exercise.
  if (undecidable)
    return {
      id,
      statement,
      verdict: "undecidable",
      reason: undecidable,
      confirm,
      contradict,
      evidence,
    };
  if (support < minSupport)
    return {
      id,
      statement,
      verdict: "undecidable",
      reason: `only ${support} testing observation(s); ${minSupport} required`,
      confirm,
      contradict,
      evidence,
    };
  const low = wilsonLow(confirm, support);
  const high = 1 - wilsonLow(contradict, support);
  const verdict = low >= 0.9 ? "supported" : high < 0.6 ? "contradicted" : "unsettled";
  return {
    id,
    statement,
    verdict,
    confirm,
    contradict,
    confidence: Number(low.toFixed(3)),
    evidence,
  };
}

// A compact histogram, for evidence blocks.
export function histogram(values) {
  const h = {};
  for (const v of values) h[v] = (h[v] ?? 0) + 1;
  return h;
}

export function quantile(sorted, q) {
  if (!sorted.length) return null;
  return Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))].toFixed(2));
}
