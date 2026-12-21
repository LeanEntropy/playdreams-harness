---
name: reference-gdd-terminus
description: Reconcile the design documents to the game that now exists, with [observed] / [inferred] / [user-specified] / [unknown-unfilmed] provenance on every mechanics claim, enforced by gdd-provenance.mjs. The terminus of the reference route — run after the build settles and before anything is reported done.
globs: ["docs/**", ".playdreams/var/state/scope-state.json"]
---
<!-- GENERATED from .playdreams/skills/reference-gdd-terminus/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# The GDD is the terminus

**Every route into a project ends in a proper GDD.** The reference route is not an exception and does
not get a lighter document: it gets a document that says, claim by claim, **where each claim came from**.

Design-doc reconciliation was **omitted from the first plan entirely** and had to be added after review.
By then the build's `docs/GDD.md` described a different game — recovered claims about mechanics the
running game did not have, while the level topology, the win condition, the tile art and the whole
power-up model had changed underneath it. Root `CLAUDE.md` was still the code template's manual.
**Rewriting root `CLAUDE.md` is not a substitute for updating the GDD.**

## The gate

```bash
node .playdreams/scripts/gdd-provenance.mjs --docs docs [--forbid "<template vocabulary>"]
```

Exit 0 only when every claim line inside every mechanics section carries one of:

| tag | meaning |
|---|---|
| `[observed]` | seen in the footage, with a citation behind it |
| `[inferred]` | reasoned from what was observed |
| `[user-specified]` | the director stated it; their words are the evidence |
| `[unknown-unfilmed]` | the footage does not contain it |

It asserts the **enumeration before the property**: finding zero mechanics sections is a **failure**, not
a clean run, because renaming a heading would otherwise let a document with no provenance anywhere pass
with nothing to say. Pass `--sections "<regex>"` when the GDD's headings genuinely differ.

**What it does not check:** whether a claim is TRUE, whether its citation supports it, or whether an
`[observed]` tag is honest. A confidently-cited wrong claim passes every rule in it. It asserts the
channel was declared; reading them is still somebody's job.

## Four rules the tags exist to enforce

1. **An inference is never promoted to a rule.** The combo reset trigger rested on **one** inferred
   instance, while time decay and shuffle were *refuted*. It is documented as **unresolved** — behind a
   named constant defaulting to `unknown` (no automatic reset) — not written down as behaviour.
2. **`unknown-unfilmed` is carried, never filled to make a document read complete.** Each one is listed
   **with the recording that would settle it**. The lint counts and prints them rather than hiding them:
   an honest incompleteness number that nothing reads is worse than none.
3. **A chosen safe reading is recorded as a choice.** *"The button renders `disabled` at zero charges"*
   is `[unknown-unfilmed]` plus a named constant with the question written beside it — never
   `[observed]`.
4. **Two qualifiers apply to every claim in the document, and belong in it:** *"absent" means "absent at
   the sweep rate"*, and **timing claims are not sound below ~60 fps** — so a 30 fps corpus asserts no
   new duration.

## Values go to `docs/balancing.csv`, carrying their provenance

**The GDD holds systems, not values here too.** A reconciled numeric value — a move budget, an HP, a
spawn rate observed in the footage — goes into `docs/balancing.csv`, not into the GDD prose. The GDD
keeps the **tagged parameter** (`[observed M-014]`); the sheet keeps the **number**, and carries the
SAME provenance the claim does: `source=observed` with the measurement id in `notes` (for
`[inferred]` use `source=assumption` and say so in `notes`). Seed a row with
`node .playdreams/scripts/balancing-seed.mjs --param "<system>:<parameter>:<value>:<unit>:<type>:<notes>"`.
A number that the footage cannot settle is `[unknown-unfilmed]` in the GDD and simply has no sheet row
yet — never invent one to fill the table.

## What the pass covers

One bounded pass after the build settles:

- Every mechanic the build now implements, and every one the design **no longer** has.
- **`docs/balancing.csv` exists and validates** (`node .playdreams/scripts/balancing-validate.mjs`) —
  every reconciled numeric value lives there with its provenance, and the GDD names the parameter, not
  the number. This is part of the terminus, before hand-back.
- The exact terminal predicate — as **implemented**, not as it reads better. If the footage cannot
  distinguish two predicates (*board-empty* vs *board-empty AND tray-empty*), state the implemented one
  and say the footage does not separate them. **Do not describe completion one way while shipping
  another.**
- Anything the footage refuted, recorded as refuted.
- Residue: an affordance that is reachable, or a config that is loaded, **without footage support**, is
  `unsupported-and-visible` and must be removed or disabled — decided **from the footage**, never by
  diffing a reference implementation (that comparison fails in both directions at once). One that is
  unreachable is `unsupported-but-harmless` and is recorded.
- Separately rewrite root `CLAUDE.md`, and run `gdd-provenance.mjs --forbid` over the template's own
  vocabulary so residue text cannot survive a rename.

## Then

- A link check over `docs/`.
- `readiness-claims.mjs` — no committed artifact may claim resemblance without a PASSED reference
  comparison and its evidence bundle on disk.
- Capture the result and record the absolute `pngPath`s in the evidence bundle manifest.
- Report the capability matrix's **carried unknowns with their remedies**, in the matrix's own words, at
  hand-back. They are the honest reason nobody may call the result a finished game.
