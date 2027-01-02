// web-divergence — the pure core of `run-web-smoke.mjs --divergence <spec.json>`: is this a GAME
// (input decides the outcome) or a MOVIE (the outcome happens whatever the player does)?
//
// From ONE seed and a fresh page per run, the driver (web-divergence-run.mjs) plays:
//   control   no input for `idle.ms` — the outcome must NOT progress (equal to its start value)
//   take A    one input script through NORMAL controls (keyboard / mouse on the page)
//   take B    a different input script, same start
//   recover   (optional) a miss → recovery → success script
// and reads ONE designer-named outcome field from the read-only `__GAME_TEST__.renderGameToText()`
// snapshot after every step. This module judges those samples.
//
// WHY IT ASSERTS THE EXPECTED OUTCOME ON BOTH TAKES, NOT MERELY "DIFFERENT". "Any state field
// differs" passes a fake: a cutscene whose RNG draw differs, a timer, a particle. The spec names the
// outcome the brief's Proof line promised and the value each take must reach; both must hold AND
// the two must differ. Side effects (rewards, deaths) are counted as start→end deltas per run so a
// double-fire shows up as 2, not as "changed".
//
// WHY ONLY NORMAL CONTROLS. A step that called `__GAME_TEST__.injectInput` (or any test API that
// writes game state) would prove the test API works, not that a player can play. The spec grammar
// has no such step: `key`, `click` and `wait` only — anything else is a malformed spec.
//
// Absent hook, absent spec, unreadable spec or an outcome field the snapshot does not carry is
// UNVERIFIABLE (verdict.mjs), never a pass.
import { unverifiable, verdict } from "./verdict.mjs";

export const UNIT = "divergence check(s)";
const STEP_KEYS = { key: ["key", "holdMs"], click: ["click", "button"], wait: ["wait"] };
const OPS = ["eq", "ne", "gt", "gte", "lt", "lte", "in"];

/** Dotted path (`player.lives`, `entities.0.x`) into a snapshot; `undefined` when missing. */
export function readPath(obj, path) {
  let cur = obj;
  for (const k of String(path).split(".")) {
    if (cur == null || typeof cur !== "object" || !(k in cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** A predicate is `{eq|ne|gt|gte|lt|lte|in: v}`; a bare value means `{eq: value}`. */
export function matches(value, pred) {
  const p = pred && typeof pred === "object" && !Array.isArray(pred) ? pred : { eq: pred };
  const checks = Object.entries(p);
  if (!checks.length) return false;
  return checks.every(([op, v]) => {
    if (op === "eq") return same(value, v);
    if (op === "ne") return !same(value, v);
    if (op === "in") return Array.isArray(v) && v.some((x) => same(value, x));
    if (typeof value !== "number" || typeof v !== "number") return false;
    return op === "gt"
      ? value > v
      : op === "gte"
        ? value >= v
        : op === "lt"
          ? value < v
          : value <= v;
  });
}

function stepErrors(step, where) {
  if (!step || typeof step !== "object" || Array.isArray(step)) return [`${where}: not an object`];
  const kind = Object.keys(STEP_KEYS).find((k) => k in step);
  if (!kind)
    return [`${where}: a step is {key}, {click:[x,y]} or {wait:ms} — normal controls only`];
  const extra = Object.keys(step).filter((k) => !STEP_KEYS[kind].includes(k));
  const errs = extra.length
    ? [`${where}: unknown field(s) ${extra.join(", ")} on a ${kind} step`]
    : [];
  if (kind === "key" && !(typeof step.key === "string" && step.key))
    errs.push(`${where}: key must be a key name`);
  if (
    kind === "click" &&
    !(Array.isArray(step.click) && step.click.length === 2 && step.click.every(Number.isFinite))
  )
    errs.push(`${where}: click must be [x, y]`);
  if (kind === "wait" && !(Number.isFinite(step.wait) && step.wait >= 0))
    errs.push(`${where}: wait must be ms >= 0`);
  if ("holdMs" in step && !(Number.isFinite(step.holdMs) && step.holdMs >= 0))
    errs.push(`${where}: holdMs must be ms >= 0`);
  return errs;
}

function predErrors(pred, where) {
  if (pred === undefined) return [`${where}: expect is required`];
  if (pred && typeof pred === "object" && !Array.isArray(pred)) {
    const bad = Object.keys(pred).filter((k) => !OPS.includes(k));
    if (!Object.keys(pred).length || bad.length)
      return [`${where}: expect ops are ${OPS.join("|")}`];
  }
  return [];
}

function runErrors(run, where, { needsExpect = true } = {}) {
  if (!run || typeof run !== "object") return [`${where}: missing`];
  const errs = [];
  if (!Array.isArray(run.script) || run.script.length === 0)
    errs.push(`${where}.script: a non-empty step list`);
  else
    for (const [i, s] of run.script.entries()) errs.push(...stepErrors(s, `${where}.script[${i}]`));
  if (needsExpect) errs.push(...predErrors(run.expect, `${where}.expect`));
  if (run.effects !== undefined)
    for (const [k, p] of Object.entries(run.effects ?? {}))
      errs.push(...predErrors(p, `${where}.effects.${k}`));
  return errs;
}

/** Validate a parsed spec. Returns { ok, errors, spec } with defaults filled. */
export function validateSpec(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { ok: false, errors: ["spec is not a JSON object"] };
  const errors = [];
  if (!(typeof raw.outcome === "string" && raw.outcome))
    errors.push("outcome: the snapshot field to judge (dotted path)");
  if (!Array.isArray(raw.takes) || raw.takes.length !== 2)
    errors.push("takes: exactly two runs [A, B]");
  else for (const [i, t] of raw.takes.entries()) errors.push(...runErrors(t, `takes[${i}]`));
  if (raw.recover !== undefined) {
    errors.push(...runErrors(raw.recover, "recover"));
    const m = raw.recover?.miss;
    if (!m || !Number.isInteger(m.afterStep) || m.afterStep < 0)
      errors.push("recover.miss.afterStep: a step index");
    else if (m.afterStep >= (raw.recover.script?.length ?? 0) - 1)
      errors.push("recover.miss.afterStep: must leave at least one recovery step after the miss");
    if (m) errors.push(...predErrors(m.expect, "recover.miss.expect"));
  }
  if (
    raw.sideEffects !== undefined &&
    !(Array.isArray(raw.sideEffects) && raw.sideEffects.every((s) => typeof s === "string"))
  )
    errors.push("sideEffects: a list of snapshot paths");
  const spec = {
    seed: Number.isInteger(raw.seed) ? raw.seed : 42,
    stepMs: Number.isFinite(raw.stepMs) && raw.stepMs > 0 ? raw.stepMs : 100,
    idleMs: Number.isFinite(raw.idle?.ms) && raw.idle.ms > 0 ? raw.idle.ms : 2000,
    outcome: raw.outcome,
    takes: raw.takes,
    recover: raw.recover,
    sideEffects: raw.sideEffects ?? [],
  };
  return { ok: errors.length === 0, errors, spec };
}

/** Side-effect deltas (end − start) for every named numeric path; null where not numeric. */
export function effectDeltas(start, end, paths) {
  const out = {};
  for (const p of paths) {
    const a = readPath(start, p);
    const b = readPath(end, p);
    out[p] = typeof a === "number" && typeof b === "number" ? b - a : null;
  }
  return out;
}

/** First step index where the two takes' outcome values differ (shorter take holds its last). */
export function firstOutcomeDifference(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const va = a[Math.min(i, a.length - 1)];
    const vb = b[Math.min(i, b.length - 1)];
    if (!same(va, vb)) return { step: i, a: va, b: vb };
  }
  return null;
}

const show = (v) => JSON.stringify(v);

function effectChecks(run, deltas, name, checks) {
  for (const [path, pred] of Object.entries(run.effects ?? {})) {
    const ok = deltas[path] !== null && deltas[path] !== undefined && matches(deltas[path], pred);
    checks.push({
      check: `${name} side effect ${path}`,
      ok,
      detail: `delta ${show(deltas[path])} vs ${show(pred)}`,
    });
  }
}

/**
 * Judge the runs. `runs` = { control, takes: [A, B], recover? }, each
 *   { start: snapshot, samples: [snapshot after each step], end: snapshot } (control: start + end).
 * Returns { verdict, checks, firstDifference, effects, outcomes }.
 */
export function evaluateDivergence(spec, runs) {
  const field = spec.outcome;
  const all = [runs.control, ...(runs.takes ?? []), runs.recover].filter(Boolean);
  for (const r of all)
    for (const s of [r.start, r.end])
      if (readPath(s, field) === undefined)
        return {
          verdict: unverifiable(`outcome field "${field}" is not in the __GAME_TEST__ snapshot`, {
            unit: UNIT,
          }),
          checks: [],
        };

  const checks = [];
  const effects = {};
  const c0 = readPath(runs.control.start, field);
  const c1 = readPath(runs.control.end, field);
  checks.push({
    check: "no-input control does not progress",
    ok: same(c0, c1),
    detail: `${field}: ${show(c0)} -> ${show(c1)}`,
  });
  effects.control = effectDeltas(runs.control.start, runs.control.end, spec.sideEffects);

  const series = [];
  const finals = [];
  spec.takes.forEach((t, i) => {
    const r = runs.takes[i];
    const name = t.label ? `take ${"AB"[i]} (${t.label})` : `take ${"AB"[i]}`;
    const v = readPath(r.end, field);
    finals.push(v);
    series.push((r.samples ?? []).map((s) => readPath(s, field)));
    checks.push({
      check: `${name} reaches its expected outcome`,
      ok: matches(v, t.expect),
      detail: `${field} = ${show(v)}, expected ${show(t.expect)}`,
    });
    effects[`take${"AB"[i]}`] = effectDeltas(r.start, r.end, spec.sideEffects);
    effectChecks(t, effects[`take${"AB"[i]}`], name, checks);
  });
  checks.push({
    check: "the two takes end in different outcomes",
    ok: !same(finals[0], finals[1]),
    detail: `${show(finals[0])} vs ${show(finals[1])}`,
  });
  const firstDifference = firstOutcomeDifference(series[0], series[1]);

  if (spec.recover && runs.recover) {
    const r = runs.recover;
    const missV = readPath(r.samples?.[spec.recover.miss.afterStep], field);
    const endV = readPath(r.end, field);
    checks.push({
      check: "recover: the miss registers",
      ok: matches(missV, spec.recover.miss.expect),
      detail: `${field} = ${show(missV)} after step ${spec.recover.miss.afterStep}, expected ${show(spec.recover.miss.expect)}`,
    });
    checks.push({
      check: "recover: success after the miss",
      ok: matches(endV, spec.recover.expect),
      detail: `${field} = ${show(endV)}, expected ${show(spec.recover.expect)}`,
    });
    effects.recover = effectDeltas(r.start, r.end, spec.sideEffects);
    effectChecks(spec.recover, effects.recover, "recover", checks);
  }

  const failed = checks.filter((c) => !c.ok);
  const v = failed.length
    ? verdict({
        status: "fail",
        checked: checks.length,
        of: checks.length,
        unit: UNIT,
        reason: failed.map((c) => c.check).join("; "),
      })
    : verdict({ status: "pass", checked: checks.length, of: checks.length, unit: UNIT });
  return {
    verdict: v,
    checks,
    firstDifference: firstDifference ? { field, ...firstDifference } : null,
    effects,
    outcomes: finals,
  };
}
