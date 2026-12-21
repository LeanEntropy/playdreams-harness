#!/usr/bin/env node
// fit-check — does the character fit the furniture? Compares the character's measured bounds with
// door openings, beds, standing headroom and seated headroom (a vehicle cabin, a covered seat),
// each with a clearance, and prints the minimum size that would fit. Use it to DECIDE a reversible
// size (the bed, the door) from the character instead of asking, and to check a built slice.
// Measure the character, never guess it: --actor-from takes a blender-glb report (its cleaned
// `after` bounds), or pass the numbers measured in the engine (collision shape, animation pose).
//   node .playdreams/scripts/fit-check.mjs --actor H,W,D [--lying L] [--seated S] [--clearance 0.1]
//     [--door [name=]HxW] [--bed [name=]LxW] [--headroom [name=]H] [--seat-headroom [name=]H] [--suggest]
//   node .playdreams/scripts/fit-check.mjs --actor-from report.json --bed 1.6x0.8 --lying 1.78
// Flags repeat. --lying is the lying pose's length (default: the standing height); --seated the
// seated pose's height. The clearance (default 0.1 m) is an example: use the project's own.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { report, verdict } from "./verdict.mjs";

const TOOL = "fit-check";
const UNIT = "fixture(s)";
export const DEFAULT_CLEARANCE = 0.1;
export const KINDS = ["door", "bed", "headroom", "seat-headroom"];
const r3 = (x) => Math.round(x * 1000) / 1000;

export function parseFixture(kind, spec) {
  const [name, dims] = String(spec).includes("=") ? String(spec).split("=") : [kind, spec];
  const parts = dims.split("x").map(Number);
  const two = kind === "door" || kind === "bed";
  if (parts.some((n) => Number.isNaN(n)) || parts.length !== (two ? 2 : 1))
    throw new Error(`--${kind} wants ${two ? "[name=]AxB" : "[name=]H"} in metres, got "${spec}"`);
  if (parts.some((n) => !(n > 0))) throw new Error(`--${kind} dimensions must be positive`);
  return two ? { kind, name, a: parts[0], b: parts[1] } : { kind, name, a: parts[0] };
}

/** What each kind needs, from the actor and the clearance. `a` is the main axis, `b` the width. */
export function minimums(actor, clearance = DEFAULT_CLEARANCE) {
  const c = clearance;
  const lying = actor.lying ?? actor.height;
  const width = Math.max(actor.width, actor.depth ?? 0);
  const m = {
    door: { a: r3(actor.height + c), b: r3(width + c) },
    bed: { a: r3(lying + c), b: r3(width + c) },
    headroom: { a: r3(actor.height + c) },
  };
  if (actor.seated) m["seat-headroom"] = { a: r3(actor.seated + c) };
  return m;
}

const LABEL = {
  door: ["opening", "high", "wide"],
  bed: ["bed", "long", "wide"],
  headroom: ["headroom", "high"],
  "seat-headroom": ["seated headroom", "high"],
};

export function fitChecks(actor, fixtures, clearance = DEFAULT_CLEARANCE) {
  const min = minimums(actor, clearance);
  return fixtures.map((f) => {
    const need = min[f.kind];
    if (!need)
      return { ...f, ok: false, reason: `${f.name}: pass --seated to check seated headroom` };
    const [what, aWord, bWord] = LABEL[f.kind];
    const short = [];
    if (f.a < need.a) short.push(`${what} ${f.a} m ${aWord}, needs ${need.a} m`);
    if (need.b !== undefined && f.b < need.b) short.push(`${f.b} m ${bWord}, needs ${need.b} m`);
    return {
      ...f,
      ok: !short.length,
      min: need,
      reason: short.length ? `${f.name}: ${short.join("; ")}` : `${f.name}: fits`,
    };
  });
}

/** The actor from a blender-glb report: the cleaned `after` bounds, else the source `before`. */
export function actorFromReport(rep) {
  const b = rep?.after ?? rep?.before;
  if (!(b?.height > 0)) return null;
  return { height: b.height, width: b.width, depth: b.depth };
}

export function main(argv) {
  const fail = (reason) => report(TOOL, verdict({ status: "fail", unit: UNIT, reason }));
  const flag = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  const all = (n) => argv.flatMap((a, i) => (a === n ? [argv[i + 1]] : []));
  let actor = null;
  try {
    if (flag("--actor-from"))
      actor = actorFromReport(JSON.parse(readFileSync(flag("--actor-from"), "utf8")));
    else if (flag("--actor")) {
      const [height, width, depth] = flag("--actor").split(",").map(Number);
      if ([height, width, depth].every((n) => n > 0)) actor = { height, width, depth };
    }
  } catch (e) {
    return fail(`cannot read --actor-from: ${e.message}`);
  }
  if (!actor)
    return fail(
      "give the measured character: --actor H,W,D (metres) or --actor-from <report.json>",
    );
  for (const k of ["lying", "seated"]) {
    const v = flag(`--${k}`);
    if (v === undefined) continue;
    if (!(Number(v) > 0)) return fail(`--${k} must be a positive number of metres`);
    actor[k] = Number(v);
  }
  const c = flag("--clearance") === undefined ? DEFAULT_CLEARANCE : Number(flag("--clearance"));
  if (!(c >= 0)) return fail("--clearance must be zero or a positive number of metres");
  let fixtures;
  try {
    fixtures = KINDS.flatMap((k) => all(`--${k}`).map((s) => parseFixture(k, s)));
  } catch (e) {
    return fail(e.message);
  }
  if (argv.includes("--suggest")) {
    const m = minimums(actor, c);
    for (const [k, v] of Object.entries(m))
      console.log(
        `[${TOOL}] minimum ${k}: ${v.b === undefined ? `${v.a} m` : `${v.a} x ${v.b} m`}`,
      );
    if (!fixtures.length) return 0;
  }
  if (!fixtures.length)
    return fail(
      "name at least one fixture (--door, --bed, --headroom, --seat-headroom) or --suggest",
    );
  const rows = fitChecks(actor, fixtures, c);
  for (const r of rows) console.log(`[${TOOL}] ${r.ok ? "fits" : "MISFIT"} ${r.reason}`);
  const bad = rows.filter((r) => !r.ok);
  const n = rows.length;
  return report(
    TOOL,
    bad.length
      ? verdict({
          status: "fail",
          checked: n,
          of: n,
          unit: UNIT,
          reason: bad.map((r) => r.reason).join("; "),
        })
      : verdict({ status: "pass", checked: n, of: n, unit: UNIT, detail: `clearance ${c} m` }),
  );
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  process.exit(main(process.argv.slice(2)));
