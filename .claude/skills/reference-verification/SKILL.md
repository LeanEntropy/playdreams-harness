---
name: reference-verification
description: Verify a footage-derived build honestly — land every new check against a frozen hash-pinned bad corpus (fired, then passed), run BOTH the per-asset audits and the reference comparison because they catch different things, order the work so no capture grades a filter, and report every declared-but-unrendered slot as UNVERIFIED rather than counting it. Run before reporting any art or feature done on the reference lane.
globs: ["results/**", ".playdreams/var/state/feature-verify.json", "tests/fixtures/**"]
---
<!-- GENERATED from .playdreams/skills/reference-verification/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Verifying a footage-derived build

`art-wired` passed **17/17** and was relayed as *"the build looks like the reference"*. The gate asks
only whether a real, non-flat file reaches each slot through a path the engine loads. Every statement it
made was true; none was about resemblance; its author had said so explicitly; and no side-by-side
against a reference frame had ever been run. That is the failure this skill exists to make impossible.

## 1. Order the work for evidence hygiene, before anything is captured

**Evidence hygiene sets order; severity does not.** While a `Color(0.7,0.7,0.7)` scrim stood over every
non-free tile, any capture used to judge art graded the **filter**, not the art. Removing it was
scheduled before every capture-graded stage independently of its (demoted) severity class.

- **Remove global visual modifiers first** — tints and scrims. While a `Color(0.7,0.7,0.7)` scrim stood
  over every non-free tile, every capture graded the filter.
- **Sequence stages that share a composition point under ONE owner.** Write-disjoint is not
  invariant-disjoint: the face-rebuild stage and the layered-level stage touch different files, but both
  change what a board capture shows — and the level stage introduces the **exact occlusion that
  contaminated the original crops**. Take the captures entirely before or entirely after, never in
  parallel. *(Stated, not mechanically enforced; the harness's decomposition test is the general form.)*
- **Candidate: not built.** The capture runner asserting no global modulate or scrim is active on the
  captured tree — or recording it in the capture sidecar so a grader can see it — would make this
  structural. It does not exist today.

## 2. Land every new check on a frozen, hash-pinned bad corpus

**A check is landed only when it has been shown to FAIL on a frozen example of the defect and to PASS on
a fixed candidate. Both directions, both recorded.** Four instruments in the first build reported
success while measuring less than they claimed: a wiring gate that checked *declared* rather than
*loaded* slots (18 of 74 declared slots were unreferenced orphans, so a build could fill every slot with
genuine art, carry a correct manifest, pass 74/74, and have ~24% of that art unable to change a pixel);
a flat-fill detector with a 6-unique-colour ceiling that a 7-colour placeholder clears; ship registries
with no opinion on behaviour; and a static autoload audit defeated by a `return` inside an inlined callee.

- Freeze the bad artifacts as a fixture **with sha256**, and `.gitattributes -text` so an autocrlf
  checkout cannot silently break every recorded hash.
- The sibling test **asserts the fixture's numbers** (39 of 42 over 2%, 77×84 shared by 30 of 42, 2
  double-bound textures, `hint_pressed` from 2 controls), so the check cannot be weakened without the
  test going red.
- **Assert the ENUMERATION before the property.** Any test whose subject is discovered at run time is
  two tests, in that order — without the first, a check reports success in proportion to how badly its
  discovery broke. Three of the four instruments above would have been caught by this one pattern.
- **`NOT RUN` / `NOT MEASURED` / `SKIP` never count as a pass.** A check that cannot measure a subject
  must **block a clean verdict for that subject**, not remove it from the tally. The plate smoothness
  check returns `ok: null` for any image below its patch size and the caller counted only `ok === false`
  as failing — so the 84×160 corner-band slot printed SKIPPED, failed nothing, and was the one the
  director rejected by eye. Three-valued verdicts (`pass` / `fail` / `not-applicable`) propagate to the
  exit code, and `not-applicable` on a **declared** slot blocks until a check that *does* apply is named.
- **A static matcher must resolve one hop through script-level symbols and report `unresolvable`** as a
  verdict distinct from both `bound` and `orphan`. Guessing bound is how a gate becomes decoration;
  guessing unbound is how it becomes noise people switch off. Three matchers written in one session were
  each defeated by a constant standing where a literal was expected, and one produced a **false
  positive** on the real build.

## 3. Run BOTH families of check — this is measured, not assumed

They catch **different** things, and neither substitutes for the other:

| | catches | blind to |
|---|---|---|
| **Reference comparison** (`reference-compare.mjs`) | structure and role defects — layout, geometry, gross palette, icon-to-role binding | **per-asset content.** It would have passed **39 of 42** contaminated glyphs and a ghosted backdrop |
| **Per-asset audits** (`art-crop-audit.mjs --family` / `--manifest` / `--bindings`, plus the smoothness check) | foreign-slot pixels, shared ink-bbox modes, double-bound textures, duplicate signals, invented smooth regions | layout, proportions, hierarchy, whether the screen resembles anything |

**One route verifier, one declarative manifest, one immutable result — and no way to type a verdict.**
`reference-route.mjs` reads `.playdreams/var/reference/route.json`, which declares every input the route
needs. It asserts the enumeration before testing any property, runs the measurement ledger first (its
failure stops the rest, because everything downstream cites ids it would not have), invokes every
declared verifier, and records each invocation with its exit code and an output hash. **A missing input
is a BLOCKING failure naming the field** — never a silent N/A, because "the argument wasn't passed" and
"the check passed" must not produce the same colour. Completion is *generated* from what ran; there is
no `--status` to type. On success the producer stamps its own `verified` stage.

```bash
node .playdreams/scripts/reference-route.mjs                        # the whole route, declared
node .playdreams/scripts/art-crop-audit.mjs --family <family> --dir <dir> [--json <out>]
node .playdreams/scripts/art-crop-audit.mjs --manifest <identity.json>
node .playdreams/scripts/art-crop-audit.mjs --bindings <icon-role-bindings.json>
node .playdreams/scripts/art-wired.mjs --slots <slots.json> --provenance <art-provenance.json>
node .playdreams/scripts/art-scene-binding.mjs …
node .playdreams/scripts/reference-compare.mjs --capture <png> --screen <id> \
     --frames <pinned-frames.json> --out <evidence-dir> [--bindings <icon-role-bindings.json>]
node .playdreams/scripts/readiness-claims.mjs [--root <dir>] [--json <out>]
```

**Neither is art review.** Do not present either as one, and do not merge their results.

Comparison rules, by specification:

- **Pass/fail per invariant. An aggregate similarity score is FORBIDDEN** — a spec violation, not a
  missing feature, because one number invites "get it closer" and becomes a fidelity convergence loop.

- A **perceptual** pass emits paired images and named discrepancies, and never the words "match" or
  "pass".
- The invariant list grows **only** from a director request. A tolerance tightens **only** with a cited
  measurement.
- A **FAIL is a result reported to the director**, not automatically a blocker — what a divergence costs
  is the director's call.

## 4. Every gate states its non-claim in its own output string

A section beside a gate does not stop someone saying "all gates pass, therefore it resembles the
reference" — **the result is what gets quoted**, so the non-claim goes in the result:

```
artWired:            PASS — wiring only; resemblance not evaluated
artDecency:          PASS — known broken-art detectors only
referenceComparison: NOT RUN | PASS | FAIL
```

A `node --test` pins those literal suffixes. `readiness-claims.mjs` then scans generated readiness
artifacts for *matches* / *resembles* / *reference-faithful* / *faithful to the reference* / *looks like
the reference* and **fails unless `referenceComparison.status == "PASS"` with its evidence bundle on
disk**. `NOT RUN` is the default and is never counted as a pass.

**The honest limit, stated where it cannot be lost: the lint governs ARTIFACTS, not conversation.** A
person can still type "it matches". What it guarantees is narrower and worth having.

## 5. An asset nothing renders is UNVERIFIED, not verified

Three tool badges shipped through every structural gate and were **all wrong** — a fully opaque 30×29
**square** where a circle belonged, a numeral tinted the dark-green tile-glyph colour instead of white,
and a digit filling the badge's whole rect so it stood at the disc's own height and spilled over the
rim. Every gate passed: the file existed, reached its declared slot, was not a flat fill, and was
registered. Nothing asked what it looked like when drawn, because **nothing drew it** — the badges
rendered `visible = false` pending a charge pool that did not exist. All three defects surfaced the hour
the consuming feature was built.

- **Every declared slot must be consumed by a live feature before art is declared done.** The asset
  manifest carries `renderedBy` naming the feature that draws each slot, `null` while none does.
- A lint lists the `null` entries as **UNVERIFIED** in the coverage report rather than counting them
  toward it, and **the first commit that sets `renderedBy` is the trigger to re-examine that slot**.
- Corollary for initialisation: a signal emitted in `_ready()` reaches nobody who connects later. Any
  state a consumer needs at startup must be **pushed after wiring**, not just announced before it. Run
  that smell test over any model→view pair.
- **Honest status:** the `renderedBy` field and its lint are specified here, not shipped. Today this is
  a manual sweep of declared-but-unconsumed slots. *(Generalised from one asset family — three defects
  on the same badge, found together because one feature landed.)*

## 6. A self-playing build passes every other gate

`player-driven.mjs` is mandatory and has two halves with **disjoint blind spots**:

```bash
node .playdreams/scripts/player-driven.mjs --run …   # behavioural: authoritative
```

The static audit alone **cannot clear a build** and says so on exit 1. The behavioural check launches
the real main scene, sends no input, and asks whether the picture **permanently and broadly** changed on
its own — **permanence, not motion, is the discriminator**, so idle animation, particle loops and shader
scrolls pass. The defect it exists for came from a doc naming a mechanism the engine does not have
(*"register it as an autoload in the test build's export preset"* — Godot has no per-preset autoload),
which produced confident, wrong compliance and a test driver in every build, **reported ready**. Treat a
doc bug of that shape with the same severity as a code bug.

## 7. Classify defects by what a later swap can repair

Three levels: **STRUCTURAL** (one file holds more than one replaceable element, or a slot is missing, or
an element is drawn in code that should be swappable), a mandatory binary **DECENCY floor**, and
**FIDELITY** (accept and move on). Contaminated crops fail the **structural** level, not the fidelity
one — a wrong-but-clean file is swappable while a fused one is not. Classify at the **smallest
independently shippable unit**; a whole screen holds items from three classes. **Expect boundary cases
to move** — an adversarial review moved four, one of them *up* to structural. An override is allowed but
must be **stated**.

## 8. Then the runtime gate, and only then a verdict

`boot-smoke` (Godot) / `unity-playmode-smoke` / `web-smoke`, then a capture, then the art verdict against
`art-direction.json`. Report the returned **absolute** `pngPath`. Record `{smoke, tests, capture}` in
`.playdreams/var/state/feature-verify.json` — the `verify-feature-gate` Stop hook blocks a production
turn that marked a feature `done` without them.
