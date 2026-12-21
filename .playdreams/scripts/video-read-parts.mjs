// video-read-parts — the D4 part protocol: what one sub-verdict may be, and the ONE place a part
// with NO SUBJECTS AT ALL is dropped from the tally.
//
// THE DEFECT THIS EXISTS FOR. Every D4 part used to answer the vacuous case the same way: nothing
// to check grades `unverifiable`. That is right for most of them and wrong for two, and the two it
// is wrong for are enough to make `pass` unreachable in practice. A read that measures only layout
// constants declares no `countBearing` record and — before this — `countBearingPart` graded it
// `unverifiable`, so the read could never come out better than `[?]` however correctly it was
// taken. A top grade nobody can reach is a grade users learn to ignore, and the whole product of
// this tool is an honest verdict.
//
// THE DISTINCTION, STATED ONCE. Two empty sets are not the same empty set:
//
//   COULD NOT CHECK   the subject is here and the instrument could not decide it — a volatile
//                     frame root, a citation that will not resolve, a count measured at one scale
//                     only, a layout run that never produced a document. Stays `unverifiable`.
//                     The remedy is to look harder or fix the instrument.
//   NO SUBJECTS       the read has nothing of this KIND and owes nothing on this dimension — no
//                     record declares `countBearing: true`, no record carries a `layoutRef`. There
//                     is no remedy, because there is no defect. Contributes NO part.
//
// WHY THIS IS NOT `pass`. `verdict()` refuses a pass over zero subjects (`verdict.mjs:95-98`) and
// `merge` never collapses a non-pass into a pass (`:183`), and both refusals are correct — a
// vacuous part must not be able to VOUCH for anything. Contributing no part at all says exactly
// what happened: this dimension had no census, so it casts no vote.
//
// AND THE TENSION THAT RESOLVES — "then what stops an EMPTY read from passing?" Nothing here has
// to: emptiness is graded ONCE, by the parts whose subject is the LEDGER rather than a kind of
// record in it. `measurementsPart` grades an empty `measurements[]` `unverifiable` ("extracted,
// nothing measured yet"), `citationsVerdict` grades a ledger that cites nothing `unverifiable`, and
// `screenIdentityPart` grades a read that emitted no number `unverifiable`. Those three are NOT
// eligible for this sentinel and must never become so: their subject exists and is empty, which is
// a state of the read. Only a part whose subject is a SUB-KIND the read may legitimately never use
// may go vacuous. If every part somehow went vacuous, `merge([])` already answers `unverifiable`
// ("merge() was given NO sub-verdicts" — `verdict.mjs:171-175`), so the floor holds structurally
// rather than by anyone remembering it.
//
// HONEST CEILING: this says a dimension had no census. It cannot tell a read that genuinely has no
// counts from one whose author forgot to mark a count `countBearing` — that second case is caught
// by a different rule, which refuses any `kind: "count"` record that does not declare the flag.

/**
 * The one legal "this part had no subjects" answer. Identity-compared, so a look-alike object
 * cannot be mistaken for it, and frozen so it cannot grow a status field and start voting.
 */
export const NO_SUBJECTS = Object.freeze({ noSubjects: true });

/** The parts that actually carry a verdict. The ONE place the sentinel is filtered, so a caller
 *  cannot half-apply the rule: everything downstream — the failing-detail collection and `merge`
 *  itself — runs off this list. */
export function gradedParts(parts) {
  return [...parts].filter((p) => p !== NO_SUBJECTS);
}
