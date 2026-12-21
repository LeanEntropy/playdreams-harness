# The verdict contract

`.playdreams/scripts/verdict.mjs` is the one shape a gate's answer is allowed to have. It exists to
refuse the **vacuous pass**: a check whose subject is a discovered, declared or configured set reports
success in proportion to how badly its discovery broke — enumerate nothing, iterate nothing, assert
nothing, exit 0, the same colour as a check that looked at everything and found it good.

**Any CLI that can exit non-zero is a gate, and a gate reports through `verdict.mjs`.** Adopt it in
the CLI's first commit: a script that ships with a hand-rolled exit code is read as settled, and
retrofitting one means changing an established contract — which is how the frozen list of
non-conforming CLIs got its entries.

## The three states

```js
export const EXIT = { pass: 0, fail: 1, unverifiable: 2 };
```

`unverifiable` means **the check ran and had nothing to check** — the instrument is fine, but there was
no subject in front of it (no config block, no declared targets, no toolchain on this box). It is never
reportable as green. `MARK` prints `[?]` for it — deliberately neither the house `[V]` nor `[X]`, because
an unverifiable that prints `[V]` re-creates the vacuous pass at the reporting layer, and one that prints
`[X]` makes "we could not look" indistinguishable from "we looked and it is broken".

`verdict()` throws rather than coerces on four invariants — most load-bearing: a `pass` over zero
subjects is refused outright (`checked === 0` on `pass` throws), and a `pass` must carry its denominator
(`of !== null`). There is no code path that constructs a silent vacuous pass through this module; a
caller has to go around it.

## An absent input is `unverifiable`, never `pass`

The rule has to be an **explicit branch**, not an early `return {block:false}` (or `{ok:true}`, or a `{}`
default that later reads as "nothing wrong"). `readBudgets()` returning `{}` for a project with no `perf`
block is exactly this shape: every rule downstream sees `budget == null`, skips itself, and the run
reaches the end having decided nothing — the fix is a branch that checks "did anything get asserted at
all" and calls `unverifiable()` before the caller ever gets to compute a `pass`. See `run-perf.mjs` (zero
budgets asserted) and `export-smoke.mjs` (no `targets` declared in scope-state, or every declared target
skipped as not-buildable-here) for the shape.

## The denominator convention

A verdict carries what it examined (`checked`) against what it was supposed to examine (`of`), and the
number printed on the line must be the number the verdict actually rests on — not a larger number that
happens to be available.

The trap is real and already shipped once: `audit-package.mjs`'s `checked` folds in the count of
*declared* forbidden roots, which is nonzero even when the project-derived half examined nothing. A run
could print `checked 3 item(s) — PASS` while having checked zero required items. The fix was a second
field, `projectChecked`, holding only the project-derived count, so "checked nothing project-derived" is
distinguishable from "checked and found nothing wrong" — and the CLI now prints both numbers rather than
the one that reads best.

## The fourth code: `absent`

`reference-measurements.mjs` extends the contract with `absent: 3` for a **declared-but-missing** input —
a caller error, not an unverifiable state:

```js
export const EXIT = { pass: 0, fail: 1, unverifiable: 2, absent: 3 };
```

`unverifiable` (2) means the subject is HERE and could not be decided — look harder, or fix the
instrument. `absent` (3) means the input the caller DECLARED is not there at all — produce it, or stop
declaring it. They are opposite remedies, and collapsing them cost a real refusal once: a route rendered
one declared code as a non-blocking note, turning a missing ledger into a note while every downstream row
ran on ids that do not exist. Neither is a pass. Most gates only ever need `unverifiable`; reach for
`absent` only when a caller can *declare* an input by name and that declaration can be wrong.

## The enumerating test and its ratchet

`verdict-contract.test.mjs` discovers every "gate" under `.playdreams/scripts` and `.playdreams/hooks` —
a file is one if it can refuse (`process.exit(1)`, `block:true`, `EXIT.fail`, or `process.exit(report(...))`)
— and asserts each one is either converted (imports `verdict.mjs`), listed in `EMPTY_OK` with a real
reason an empty set there is a true non-event, or named in `verdict-contract-pending.mjs`'s
`FROZEN_PENDING` set.

`FROZEN_PENDING` is **closed**: a file not in it at landing may never be added — a new gate has no
migration excuse and imports the contract from its first commit. Converting a gate means removing its
name from that set and lowering `MAX_PENDING` in the test by the same count, in the same commit — the
list may only shrink, and the test fails if it doesn't. A gate whose name is still in `FROZEN_PENDING`
after conversion, or a `MAX_PENDING` left at the old number, is what the ratchet exists to catch.
