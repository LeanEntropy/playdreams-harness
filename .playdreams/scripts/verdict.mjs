// verdict — the one shape a gate's answer is allowed to have, and the one place a VACUOUS PASS is
// refused.
//
// THE DEFECT THIS EXISTS FOR. A check whose subject is a discovered, declared or configured set
// reports success in proportion to how badly its discovery broke: enumerate nothing, iterate
// nothing, assert nothing, exit 0 — the same colour as a check that looked at everything and found
// it good. A perf gate with no budgets, an export gate that built no target, a package audit run
// against the wrong directory: all three printed a pass. The remedy is not a better default. It is
// a THIRD state, and a constructor that will not let a caller reach the first one by accident.
//
// This module is a SHAPE, NOT A POLICY. It has no filesystem access, no argv parsing and no
// knowledge of gates, which is what lets every gate in the tree depend on it. Whether an empty set
// is a legitimate non-event or a broken instrument is something only the caller knows; the module
// refuses to guess, and refuses the pass.
//
// HONEST CEILING: constructing a verdict through here proves the SHAPE is honest, never that the
// caller put the right branch in front of it. A converted file can still grow a fresh vacuous path.
// This raises the floor; reading the diff is still somebody's job.
//
// See also: `vacuity-lint.mjs` (the same family, in TEST files) and `verdict-contract.test.mjs`
// (the enumerating test that asserts gates actually import this).

// ── THE EXIT CODES, AND WHY THERE ARE FOUR ───────────────────────────────────
// 0/1/2 were promoted verbatim from `conformance-run.mjs`, the first file in the tree to carry the
// contract. 3 was added by `reference-measurements.mjs` and its justification is preserved here
// because it is not obvious: `unverifiable` (2) and `absent` (3) are different states with OPPOSITE
// remedies. 2 means the subject is HERE and could not be decided — look harder, or fix the
// instrument. 3 means the input the caller DECLARED is not there at all — produce it, or stop
// declaring it. Collapsing them cost a real refusal: a route that renders one declared code as a
// non-blocking note turned a missing ledger into a note, while every downstream row ran on ids that
// do not exist. Neither 2 nor 3 is a pass.
export const EXIT = Object.freeze({ pass: 0, fail: 1, unverifiable: 2, absent: 3 });

// `[?]` and `[-]` are deliberately NOT the house `[V]`/`[X]`. An unverifiable that prints `[V]`
// re-creates the whole family at the reporting layer; one that prints `[X]` makes "we could not
// look" indistinguishable from "we looked and it is broken".
export const MARK = Object.freeze({
  pass: "[V]",
  fail: "[X]",
  unverifiable: "[?]",
  absent: "[-]",
});

export const STATUSES = Object.freeze(["pass", "fail", "unverifiable", "absent"]);

/** Statuses that owe a reason: the third and fourth states are never silence. */
const NEEDS_REASON = new Set(["unverifiable", "absent"]);

/** fail > absent > unverifiable > pass. `merge` NEVER collapses a non-pass into a pass. */
const SEVERITY = { pass: 0, unverifiable: 1, absent: 2, fail: 3 };

const DEFAULT_UNIT = "subject(s)";

class VerdictError extends Error {}

export { VerdictError };

function bad(msg) {
  throw new VerdictError(`[verdict] ${msg}`);
}

/**
 * Construct the ONLY legal verdict object. Four invariants, and they THROW rather than coerce —
 * a silent coercion is how this defect family survives a refactor.
 *
 * @param {object} v
 * @param {"pass"|"fail"|"unverifiable"|"absent"} v.status
 * @param {number} [v.checked] what the instrument actually examined
 * @param {number|null} [v.of] the population it was supposed to examine
 * @param {string} [v.unit] plural noun naming the SUBJECT ("budget(s)"), never "checks"
 * @param {string} [v.subject] optional label for what was examined
 * @param {string} [v.reason] mandatory on `unverifiable` / `absent`
 * @param {string} [v.detail] optional trailing clause
 * @param {string} [v.tool] optional, only used to sharpen the thrown message
 */
export function verdict({
  status,
  checked = 0,
  of = null,
  unit = DEFAULT_UNIT,
  subject,
  reason,
  detail,
  tool,
} = {}) {
  const who = tool ? `${tool}: ` : "";
  if (!STATUSES.includes(status))
    bad(`${who}status must be one of ${STATUSES.join(" | ")}, got ${JSON.stringify(status)}`);
  if (!Number.isInteger(checked) || checked < 0)
    bad(`${who}checked must be a non-negative integer, got ${JSON.stringify(checked)}`);
  if (of !== null && (!Number.isInteger(of) || of < 0))
    bad(`${who}of must be a non-negative integer or null, got ${JSON.stringify(of)}`);

  // 1. A pass over zero subjects is the defect itself.
  if (status === "pass" && checked === 0)
    bad(
      `${who}a pass over ZERO subjects is unverifiable, not a pass — use unverifiable(reason) and say what could not be looked at`,
    );
  // 2. No denominator, no census.
  if (status === "pass" && of === null)
    bad(
      `${who}a pass must carry its denominator ('of') — if you cannot say what the population was, you did not run a census`,
    );
  // 3. The instrument reported more than exists, so one of the two numbers is not what it claims.
  if (of !== null && checked > of)
    bad(`${who}checked (${checked}) exceeds of (${of}) — the instrument counted more than exists`);
  // 4. The third and fourth states are not silence.
  if (NEEDS_REASON.has(status) && !(typeof reason === "string" && reason.trim()))
    bad(`${who}status '${status}' requires a non-empty reason`);

  return Object.freeze({
    status,
    checked,
    of,
    unit,
    ...(subject ? { subject } : {}),
    ...(reason ? { reason } : {}),
    ...(detail ? { detail } : {}),
  });
}

/** Shorthand for the discovery-broke / could-not-look case. */
export function unverifiable(reason, o = {}) {
  return verdict({ checked: 0, of: null, ...o, status: "unverifiable", reason });
}

/** Shorthand for "the input the caller DECLARED is not there". A caller error, not our state. */
export function absent(reason, o = {}) {
  return verdict({ checked: 0, of: null, ...o, status: "absent", reason });
}

/**
 * The one non-vacuity one-liner: returns an `unverifiable` verdict when the discovered set is
 * empty, else `null` so the caller carries on.
 *
 *   const empty = nonEmpty(files.length, "GDD file(s)", "docs/ has no .md");
 *   if (empty) process.exit(report("gdd-lint", empty));
 */
export function nonEmpty(n, what, why) {
  if (n !== 0) return null;
  return unverifiable(
    why ||
      `no ${what} were discovered — a check that found nothing to examine has examined nothing`,
    { of: 0, unit: what },
  );
}

/**
 * THE VERDICT LINE. One line, always, in every status:
 *   [<tool>] <mark> <STATUS>: <checked> of <of> <unit> — <clause>
 *
 * The two integers are mandatory on `pass`; an unknown denominator prints the word `unknown`
 * rather than vanishing, because a verdict without a denominator is not a verdict. `fail` may
 * omit them entirely — a hard error has no population.
 */
export function line(tool, v) {
  const head = `[${tool}] ${MARK[v.status]} ${v.status.toUpperCase()}:`;
  const countable = v.status !== "fail" || v.of !== null || v.checked > 0;
  const nums = countable ? ` ${v.checked} of ${v.of === null ? "unknown" : v.of} ${v.unit}` : "";
  const subject = v.subject ? ` [${v.subject}]` : "";
  const clause = [v.reason, v.detail].filter(Boolean).join(" — ");
  return `${head}${nums}${subject}${clause ? ` — ${clause}` : ""}`;
}

/**
 * Print the verdict line (stdout on pass, stderr otherwise) and return the exit code.
 * Callers do `process.exit(report("run-perf", v))`.
 */
export function report(tool, v, io = console) {
  const text = line(tool, v);
  if (v.status === "pass") io.log(text);
  else io.error(text);
  return EXIT[v.status];
}

/**
 * Combine sub-verdicts. any `fail` => fail; else any `absent` => absent; else any `unverifiable`
 * => unverifiable; else pass. It NEVER collapses a non-pass into a pass.
 *
 * The numerator and denominator sum across parts; the denominator goes `null` the moment any part
 * could not name its own population, which is itself information.
 */
export function merge(parts, { unit = DEFAULT_UNIT, detail, reason } = {}) {
  const list = [...parts];
  if (list.length === 0)
    return unverifiable(
      "merge() was given NO sub-verdicts — nothing was combined and nothing was checked",
      { of: 0, unit },
    );
  let worst = "pass";
  for (const p of list) if (SEVERITY[p.status] > SEVERITY[worst]) worst = p.status;
  const checked = list.reduce((a, p) => a + p.checked, 0);
  const of = list.some((p) => p.of === null) ? null : list.reduce((a, p) => a + p.of, 0);
  const reasons = list.filter((p) => NEEDS_REASON.has(p.status) && p.reason).map((p) => p.reason);
  if (worst === "pass" && (checked === 0 || of === null))
    return unverifiable(
      "every sub-verdict passed but the combined census is empty or has no denominator — the parts checked nothing",
      { of, unit },
    );
  return verdict({
    status: worst,
    checked,
    of,
    unit,
    reason: NEEDS_REASON.has(worst)
      ? reason || reasons.join("; ") || "one or more parts could not be decided"
      : undefined,
    detail,
  });
}
