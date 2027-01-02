// feature-scenario — the scenario spec a `scenario` / `timing` check runs (`feature-scenario/1`),
// stored at `docs/features/<ID>/scenarios/<name>.json` (project root). Pure schema + path rules; the
// validator, feature-checks.mjs and feature-reference.mjs share them.
//
//   {
//     "schema": "feature-scenario/1",
//     "entry":  { "scene": "res://scenes/victory.tscn", "args": ["--route=victory"] },
//     "seed":   { "args": ["--seed-profile=streak-day-3"] },
//     "fixedFps": 30,
//     "burst":  { "frames": 24, "intervalFrames": 2, "afterFrames": 0 },
//     "events": ["day_marked", "bloom_start", "bloom_end"],
//     "tolerances": { "frameDelta": 8, "maxDiffFraction": 0.02, "eventMs": 100 },
//     "masks":  [{ "rect": [0, 0, 1, 0.05], "justification": "status-bar clock changes every run" }],
//     "stages": [{ "from": "bloom_start", "to": "bloom_end", "minMs": 400 }],
//     "hitch":  { "ms": 300, "frame": 5 }
//   }
//
// `entry.args` and `seed.args` reach the game as USER args (after `--`, OS.get_cmdline_user_args()):
// the entry route puts the transition INTO the screen inside the burst; the seed args tell the
// game's own debug seeder which save state to build. Every run gets a private user:// (isolated), so
// no real profile leaks in. Args are data, never executed: each must look like a plain `--flag[=v]`.
// Mask rects are fractions of the frame (0..1), so they survive the reference downscale.
export const SCENARIO_SCHEMA = "feature-scenario/1";
export const SCENARIO_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SCENE_RE = /^res:\/\/[A-Za-z0-9_./-]+\.tscn$/;
const ARG_RE = /^--?[A-Za-z0-9][A-Za-z0-9_.:=/,+@-]{0,199}$/;
// Flags the harness itself owns: a scenario may not smuggle them in through its args.
const RESERVED = ["--capture", "--pd-hitch", "--witness", "--resolution", "--fixed-fps", "--path"];
const EVENT_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
export const MIN_JUSTIFICATION = 12;
export const DEFAULT_HITCH = Object.freeze({ ms: 250, frame: 3 });
export const MAX_HITCH_MS = 10000;

/** Project-root path of a scenario spec. */
export const scenarioRel = (feature, name) => `docs/features/${feature}/scenarios/${name}.json`;

/** The scenario name a check target names, or null when the target is not `scenarioRel(feature, …)`. */
export function scenarioNameOf(feature, target) {
  const t = String(target ?? "").replaceAll("\\", "/");
  const prefix = `docs/features/${feature}/scenarios/`;
  if (!t.startsWith(prefix) || !t.endsWith(".json")) return null;
  const name = t.slice(prefix.length, -".json".length);
  return SCENARIO_NAME_RE.test(name) ? name : null;
}

const num = (v, { min = 0, max = Infinity, int = false } = {}) =>
  typeof v === "number" &&
  Number.isFinite(v) &&
  v >= min &&
  v <= max &&
  (!int || Number.isInteger(v));

function argsErrors(where, args, E) {
  if (args === undefined) return;
  if (!Array.isArray(args) || args.length > 32) return E(`${where}.args must be an array (max 32)`);
  for (const a of args) {
    if (typeof a !== "string" || !ARG_RE.test(a))
      E(`${where}.args: ${JSON.stringify(a)} is not a plain --flag[=value]`);
    else if (RESERVED.some((r) => a === r || a.startsWith(`${r}=`) || a.startsWith(`${r}-`)))
      E(`${where}.args: ${a} is a harness-owned flag`);
  }
}

/**
 * Validate a parsed spec. `kind` is the check kind using it (`timing` also needs stages).
 * Returns { errors: [], warnings: [] }.
 */
export function validateScenario(spec, { kind = "scenario" } = {}) {
  const errors = [];
  const warnings = [];
  const E = (m) => errors.push(m);
  if (!spec || typeof spec !== "object" || Array.isArray(spec))
    return { errors: ["not a JSON object"], warnings };
  if (spec.schema !== SCENARIO_SCHEMA) E(`schema is ${spec.schema}, expected ${SCENARIO_SCHEMA}`);
  if (!SCENE_RE.test(String(spec.entry?.scene ?? "")) || String(spec.entry?.scene).includes(".."))
    E("entry.scene must be a res://….tscn path (no ..)");
  argsErrors("entry", spec.entry?.args, E);
  if (spec.seed !== undefined) argsErrors("seed", spec.seed?.args, E);
  if (spec.fixedFps !== undefined && !num(spec.fixedFps, { min: 1, max: 240, int: true }))
    E("fixedFps must be an integer 1..240");
  const b = spec.burst ?? {};
  if (!num(b.frames, { min: 2, max: 240, int: true })) E("burst.frames must be an integer 2..240");
  if (b.intervalFrames !== undefined && !num(b.intervalFrames, { min: 1, max: 120, int: true }))
    E("burst.intervalFrames must be an integer 1..120");
  if (b.afterFrames !== undefined && !num(b.afterFrames, { min: 0, max: 600, int: true }))
    E("burst.afterFrames must be an integer 0..600");
  const ev = spec.events;
  if (!Array.isArray(ev) || !ev.length) E("events must list at least one expected event");
  else {
    for (const e of ev)
      if (typeof e !== "string" || !EVENT_RE.test(e))
        E(`events: ${JSON.stringify(e)} is not an event name`);
    if (new Set(ev).size !== ev.length) E("events: names must be unique (order is asserted)");
  }
  const t = spec.tolerances ?? {};
  if (!num(t.frameDelta, { min: 0, max: 255 })) E("tolerances.frameDelta must be 0..255");
  if (!num(t.maxDiffFraction, { min: 0, max: 1 })) E("tolerances.maxDiffFraction must be 0..1");
  if (!num(t.eventMs, { min: 0, max: 60000 })) E("tolerances.eventMs must be 0..60000 ms");
  for (const [i, m] of (Array.isArray(spec.masks) ? spec.masks : []).entries()) {
    const r = m?.rect;
    if (
      !Array.isArray(r) ||
      r.length !== 4 ||
      !r.every((v) => num(v, { min: 0, max: 1 })) ||
      r[0] + r[2] > 1 ||
      r[1] + r[3] > 1
    )
      E(`masks[${i}].rect must be [x, y, w, h] fractions inside the frame`);
    const j = typeof m?.justification === "string" ? m.justification.trim() : "";
    if (j.length < MIN_JUSTIFICATION)
      E(
        `masks[${i}] has no written justification (at least ${MIN_JUSTIFICATION} characters): an unexplained mask hides a regression`,
      );
  }
  if (spec.masks !== undefined && !Array.isArray(spec.masks)) E("masks must be an array");
  const stages = Array.isArray(spec.stages) ? spec.stages : [];
  for (const [i, s] of stages.entries()) {
    if (!ev?.includes?.(s?.from) || !ev?.includes?.(s?.to))
      E(`stages[${i}]: from/to must be listed events`);
    else if (ev.indexOf(s.from) >= ev.indexOf(s.to))
      E(`stages[${i}]: ${s.from} must come before ${s.to}`);
    if (!num(s?.minMs, { min: 1, max: 600000 }))
      E(`stages[${i}].minMs must be a positive number of ms`);
  }
  if (kind === "timing" && !stages.length)
    E("a timing check needs stages[] (minimum visible duration per stage)");
  if (spec.hitch !== undefined) {
    if (
      !num(spec.hitch?.ms, { min: 1, max: MAX_HITCH_MS, int: true }) ||
      !num(spec.hitch?.frame, { min: 0, max: 100000, int: true })
    )
      E(`hitch must be { ms: 1..${MAX_HITCH_MS}, frame: >= 0 } (integers)`);
  }
  if (kind === "scenario" && spec.fixedFps === undefined)
    warnings.push(
      "no fixedFps: frame timing then follows the wall clock and the burst is not deterministic",
    );
  return { errors, warnings };
}

/** The user args the hitch pair travels as (screenshot.gd / feature_markers.gd read them). */
export function hitchUserArgs({ ms, frame } = DEFAULT_HITCH) {
  return [`--pd-hitch-ms=${ms}`, `--pd-hitch-frame=${frame}`];
}

/** Mirror of feature_markers.gd parse_hitch: { ms, frame } or null when off / malformed. */
export function parseHitchArgs(userArgs = []) {
  let ms = 0;
  let frame = -1;
  for (const a of userArgs) {
    const s = String(a);
    if (s.startsWith("--pd-hitch-ms=")) {
      const v = s.slice("--pd-hitch-ms=".length);
      ms = /^[+-]?\d+$/.test(v) ? Number(v) : 0;
    } else if (s.startsWith("--pd-hitch-frame=")) {
      const v = s.slice("--pd-hitch-frame=".length);
      frame = /^[+-]?\d+$/.test(v) ? Number(v) : -1;
    }
  }
  if (ms <= 0 || frame < 0) return null;
  return { ms: Math.min(ms, MAX_HITCH_MS), frame };
}

/** The game's user args for one run of `spec` (entry route, then seed, then an optional hitch). */
export function scenarioUserArgs(spec, { hitch = null } = {}) {
  return [
    ...(spec.entry?.args ?? []),
    ...(spec.seed?.args ?? []),
    ...(hitch ? hitchUserArgs(hitch) : []),
  ];
}
