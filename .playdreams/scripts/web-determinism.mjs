// The web-smoke determinism pass (1.1). _threejs-engineering.md has always LISTED
// "same seed + input sequence -> byte-identical renderGameToText() across two runs"
// as a done-criterion and nothing ever ran it. This runs it: two FRESH pages, one
// seed, one scripted input burst, compared as raw text. Plus two invariants with an
// EXTERNAL truth (not author-chosen thresholds): nothing in the snapshot goes
// non-finite, and the template's own declared feel invariant.
//
// Split out of web-smoke-passes.mjs to keep both files inside the size budget;
// run-web-smoke.mjs drives it behind --determinism.
import { launchGameTestPage } from "./web-run-util.mjs";

// A fixed, framework-agnostic burst over the contract's semantic input verbs. No
// `tap` — that one is viewport-dependent and would make the script framing-bound.
export const DETERMINISM_SCRIPT = [
  { action: "right", ms: 300 },
  { action: "down", ms: 300 },
  { action: "left", ms: 200 },
  { action: "up", ms: 200 },
  { action: "stop", ms: 200 },
];

const NON_FINITE_STRINGS = new Set(["NaN", "Infinity", "-Infinity"]);

function sweepFinite(value, ref, at, out) {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) out.push(`${at} = ${value}`);
    return;
  }
  if (typeof value === "string") {
    if (NON_FINITE_STRINGS.has(value)) out.push(`${at} = "${value}"`);
    return;
  }
  if (value === null) {
    // JSON.stringify writes NaN/Infinity as null, so a field that WAS a finite
    // number and reads null now is the on-the-wire signature of a non-finite one.
    if (typeof ref === "number" && Number.isFinite(ref))
      out.push(`${at} = null (was ${ref} — NaN/Infinity serialises as null)`);
    return;
  }
  if (Array.isArray(value)) {
    const r = Array.isArray(ref) ? ref : [];
    for (let i = 0; i < value.length; i++) sweepFinite(value[i], r[i], `${at}[${i}]`, out);
    return;
  }
  if (typeof value === "object") {
    const r = ref && typeof ref === "object" ? ref : {};
    for (const [k, v] of Object.entries(value)) sweepFinite(v, r[k], at ? `${at}.${k}` : k, out);
  }
}

// Pure. `reference` is an EARLIER snapshot of the same game: it is what makes the
// null-signature check possible (a field that was a number and is now null).
// Without it only literal non-finite numbers/strings and an unparseable snapshot
// are caught.
export function assertFiniteTransforms(snapshot, reference = null) {
  if (!snapshot || typeof snapshot !== "object")
    return { ok: false, offenders: ["snapshot is not an object"] };
  if (typeof snapshot.raw === "string" && Object.keys(snapshot).length === 1)
    return { ok: false, offenders: [`snapshot is not valid JSON: ${snapshot.raw.slice(0, 160)}`] };
  const offenders = [];
  sweepFinite(snapshot, reference, "", offenders);
  return { ok: offenders.length === 0, offenders };
}

// Pure. The template's OPTIONAL feel invariant (__GAME_TEST__.checkInvariants).
// Not declared = not a failure (existing prototypes stay green); declared and
// broken IS a failure.
export function invariantVerdict(violations) {
  if (violations === null || violations === undefined)
    return {
      ok: true,
      declared: false,
      note: "template declares no feel invariant (optional __GAME_TEST__.checkInvariants)",
    };
  if (!Array.isArray(violations))
    return {
      ok: false,
      declared: true,
      violations: [`checkInvariants() must return string[], got ${typeof violations}`],
    };
  return { ok: violations.length === 0, declared: true, violations };
}

// Pure: index of the first differing character, or -1 when equal.
export function firstDifference(a, b) {
  if (a === b) return -1;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return n;
}

export function parseSnapshot(text) {
  try {
    return JSON.parse(text);
  } catch {
    return { raw: String(text) };
  }
}

// One seeded, scripted run on a FRESH page. Fresh matters: a second run on the
// same page would inherit the first run's accumulator, RNG draws and view state.
async function scriptedRun(playwright, url, { seed, script }) {
  const gp = await launchGameTestPage({ playwright, url });
  try {
    if (!gp.hasGameTest) return { ok: false, reason: "window.__GAME_TEST__ never appeared" };
    await gp.setSeed(seed);
    const initial = await gp.page.evaluate(() => window.__GAME_TEST__.renderGameToText());
    for (const s of script) {
      await gp.injectInput(s.action);
      await gp.advanceTime(s.ms);
    }
    const final = await gp.page.evaluate(() => window.__GAME_TEST__.renderGameToText());
    const violations = await gp.page.evaluate(() =>
      typeof window.__GAME_TEST__.checkInvariants === "function"
        ? window.__GAME_TEST__.checkInvariants()
        : null,
    );
    return { ok: true, initial, final, violations };
  } finally {
    await gp.close();
  }
}

export async function runDeterminismPass(
  playwright,
  url,
  { seed = 42, script = DETERMINISM_SCRIPT } = {},
) {
  const a = await scriptedRun(playwright, url, { seed, script });
  if (!a.ok) return { ok: false, reason: a.reason };
  const b = await scriptedRun(playwright, url, { seed, script });
  if (!b.ok) return { ok: false, reason: b.reason };

  const identical = a.final === b.final;
  const finite = assertFiniteTransforms(parseSnapshot(a.final), parseSnapshot(a.initial));
  const invariants = invariantVerdict(a.violations);
  return {
    ok: identical && finite.ok && invariants.ok,
    seed,
    steps: script.length,
    identical,
    finite,
    invariants,
    ...(identical ? { snapshot: a.final } : { diffAt: firstDifference(a.final, b.final) }),
    ...(identical ? {} : { runA: a.final, runB: b.final }),
  };
}

// The run-web-smoke summary lines for this pass (moved here for run-web-smoke.mjs's line cap).
export function printDeterminism(d) {
  if (!d) return;
  if (d.skipped) {
    console.log(`[web-smoke] determinism: SKIP (${d.reason})`);
    return;
  }
  console.log(
    `[web-smoke] determinism: ${d.ok ? "PASS" : "FAIL"}` +
      (d.reason ? ` (${d.reason})` : ` (seed ${d.seed}, ${d.steps} scripted steps)`),
  );
  if (d.identical === false)
    console.log(
      `[web-smoke]   replay DIVERGED at char ${d.diffAt}\n    A: ${d.runA}\n    B: ${d.runB}`,
    );
  for (const o of d.finite?.offenders ?? []) console.log(`[web-smoke]   non-finite: ${o}`);
  for (const v of d.invariants?.violations ?? []) console.log(`[web-smoke]   invariant: ${v}`);
  if (d.invariants?.declared === false) console.log(`[web-smoke]   ${d.invariants.note}`);
}
