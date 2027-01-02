// The instrument-ceiling rule of the measurement record (reference-measurements.mjs runs it).
import { INSTRUMENT_FIELDS, INSTRUMENT_UNBOUNDED } from "./reference-vocabulary.mjs";

// ── the instrument ceiling ───────────────────────────────────────────────────
// A MEASUREMENT EQUAL TO ITS INSTRUMENT'S MAXIMUM IS A LOWER BOUND, NOT A VALUE.
//
// THE CASE IT COMES FROM (the reference-lane R&D run, 2026-08-16/17). A census classified every cell
// of an 8x8 front-face lattice and reported "64 of 64 cells accounted for". The instrument cannot
// return more than 64: no possible state of the world makes that ratio anything but 1, so the reading
// carries no information about whether there were exactly 64 or more than 64. Every field on the
// record was correct and the completeness evidence read as an exhaustive census. The record it
// produced was later RETRACTED, and the values that replaced it were several times larger.
//
// WHY THIS RULE IS DIFFERENT FROM THE TWO NEXT TO IT, which is the whole reason it is worth having.
// `completenessRatioProblems` (reference-measurements.mjs) fires on the record's own PROSE, and `enumeration.closure.basis:
// "lattice-complete"` fires on an author-declared closure — both require the author to have already
// understood the problem, and the second is reachable only from a `structure` record. This one runs
// off ARITHMETIC over a number the author has NO MOTIVE TO FALSIFY: `maximum` is a fact about the
// TOOL, not about the answer. An author who sincerely believes 64 is exact still writes
// `maximum: 64` truthfully, and the comparison then contradicts them without needing their agreement.
//
// WHAT A LIVE RUN WOULD SURFACE. This harness ships the instrument and holds no ledger of its own, so
// no live migration has been run here and no live count is claimed. What such a run would produce is
// stated as a SHAPE, not a number: every `count` record predating this rule owes a declaration and
// will report one Rule-B finding each until migrated; the Rule-A hits are the subset that then
// declare a ceiling their own value reaches, and those are the ones to expect RETRACTIONS from rather
// than annotations — a value at its ceiling that cannot be re-derived is not fixable by adding a
// field. A project running the rule for the first time should read the Rule-B count as the size of
// the migration and the Rule-A count as the size of the damage.

// WHOSE NUMBER OWES A DECLARED INSTRUMENT — AND WHY THIS IS A DECLARATION AND NOT A DETECTION.
//
// "Did this value come out of an enumerating instrument?" is NOT decidable from a record. A number
// carries no trace of what could not have exceeded it, and the only fields that could hint at one are
// prose. Prose detection is exactly what has already been measured wrong here: the completeness-ratio
// rule shipped green on frozen fixtures and was 33% wrong on its first contact with a live corpus,
// matching value lists (`34/34/32`, `67/70/65/65`) that are measurements rather than ratios. A
// detector for "this sounds like a census" would be that mistake with a wider surface.
//
// So it is DECLARED, and the obligation is placed only where the author has already declared it. A
// `count` is by definition the output of an enumeration — the kind IS the statement "this value is a
// tally of discrete things" — so a count record owes an instrument the way a `structure` record owes
// a `temporalProperty`, and the honest answer is always available: either the tool had a ceiling, or
// it did not and the record says so in one line.
//
// `structure` is deliberately NOT here, and its absence is not an oversight. A structure claim is
// already under a stronger, purpose-built obligation — `temporalProperty`, `enumeration.population`
// and a `closure.basis`, where `lattice-complete` ALREADY forces `bound: "lower"` — so adding this
// one would duplicate a rule it cannot improve on. Everything else (a layout constant, a colour, a
// duration, a UI box) is not a tally at all, and demanding a ceiling there is the wall of false
// obligations that gets a rule switched off. Fail closed on the one kind where the question is
// unambiguous; measure the rest through `RULE_REACH` rather than guessing at it.
export const ENUMERATING_KINDS = ["count"];

// A `why` this short is a field filled to satisfy a check rather than an answer: "64" and "the max"
// derive nothing. The floor is low on purpose — it refuses the empty gesture, not brevity.
const WHY_MIN_CHARS = 12;

/**
 * Rules A (the ceiling), B (the declaration) and C (the shape), in that order of importance.
 *
 * Rule A is pure arithmetic between two declared numbers and cannot produce a false positive: either
 * the value reaches the stated maximum or it does not. Rule B is the one that can be noisy, which is
 * why its reach is a single kind. Rule C exists so a declaration cannot be satisfied by an object
 * with the right key names and nothing in them.
 */
export function instrumentProblems(m, where) {
  const p = [];
  const named = (v) => typeof v === "string" && v.trim() !== "";
  const inst = m?.instrument;
  const declared = inst !== undefined && inst !== null;

  // (B) THE DECLARATION. Only where the kind already says the value is a tally — see above.
  if (!declared) {
    if (ENUMERATING_KINDS.includes(m?.kind) && typeof m?.value === "number")
      p.push(
        `${where}: a \`${m.kind}\` is the output of an enumeration, and every enumeration runs on an instrument with a reach — declare \`instrument\` {${INSTRUMENT_FIELDS.join(", ")}}: what the instrument is, the largest value it could have returned, and why that is the largest. Use \`maximum: "${INSTRUMENT_UNBOUNDED}"\` when it genuinely has no ceiling and say in \`why\` what could have raised the count. This cannot be inferred from the number: a reading carries no trace of what it could not have exceeded, and a value AT its instrument's ceiling is indistinguishable from an exact one.`,
      );
    return p;
  }

  // (C) THE SHAPE. A malformed instrument is reported and then not read — a `maximum` that is not a
  // number cannot be compared with anything, and pretending otherwise is how a check reports the
  // colour of one that passed.
  if (typeof inst !== "object" || Array.isArray(inst))
    return [`${where}: \`instrument\` must be an object {${INSTRUMENT_FIELDS.join(", ")}}`];
  if (!named(inst.of))
    p.push(
      `${where}: \`instrument.of\` must name the instrument — "the 8x8 front-face lattice census", "the visible tray region". A maximum belongs to a tool, and an unnamed tool cannot be argued with.`,
    );
  const max = inst.maximum;
  const bounded = Number.isFinite(max);
  if (!bounded && max !== INSTRUMENT_UNBOUNDED)
    p.push(
      `${where}: \`instrument.maximum\` must be a finite number — the largest value this instrument could have returned — or the word "${INSTRUMENT_UNBOUNDED}" when it has no ceiling. ${max === null || max === undefined ? 'An empty field is a placeholder, not a declaration, and a placeholder must never read as "there is nothing here to check".' : `${JSON.stringify(max)} is neither.`}`,
    );
  if (!named(inst.why) || inst.why.trim().length < WHY_MIN_CHARS)
    p.push(
      `${where}: \`instrument.why\` must say where that maximum comes from ("the lattice has 64 cells"; or, for an unbounded instrument, what could have raised the reading) — the maximum is the one number here nobody can check from outside, and a ceiling with no derivation is a number that can be raised until this rule stops firing`,
    );

  if (!bounded || typeof m?.value !== "number") return p;

  // A READING ABOVE THE CEILING IS INCOHERENT, NOT SATURATED, and `bound: "lower"` does not fix it:
  // one of the two numbers is wrong, or the value did not come out of the instrument the record
  // names. Reported separately from (A) because the remedy is different.
  if (m.value > max)
    p.push(
      `${where}: value ${m.value} EXCEEDS the maximum ${max} its own instrument can return — either one of the two numbers is wrong or the value did not come from the instrument this record names. This is not a bound that can be declared away: a reading above its ceiling is not a floor, it is a record contradicting itself.`,
    );

  // (A) THE CEILING. The whole rule in one comparison.
  if (m.value >= max && m?.bound !== "lower")
    p.push(
      `${where}: value ${m.value} is at or above the maximum ${max} its own instrument can return (${String(inst.why ?? "no reason given").trim()}) — an instrument at saturation reports a LOWER BOUND, not a value. No state of the world makes that reading anything but its own ceiling, so it cannot distinguish "exactly ${max}" from "more than ${max}", and the record must not read as though it could. Declare \`bound: "lower"\`, or re-derive the value with an instrument whose reach exceeds the answer.`,
    );
  return p;
}
