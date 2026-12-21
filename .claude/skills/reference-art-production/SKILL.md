---
name: reference-art-production
description: Produce art for a footage-derived build without shipping contaminated crops — choose a source region where the element is ISOLATED and let its own measured disqualifier block, prove the reference HAS the element before making one, find the fully-exposed frame before building any estimator, run every producer as a committed script, bind identity for index-addressed families, and drop a rung on budget exhaustion. Run after the absence list, before any asset is produced.
globs: ["art/**", ".playdreams/var/reference/**", ".playdreams/var/jen/**"]
---
<!-- GENERATED from .playdreams/skills/reference-art-production/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Producing art from footage

The first footage-derived build shipped **39 of 42** tile faces holding pixels belonging to another
slot, **30 of 42** sharing one ink bbox at exactly 77×84, **0 of 42** in the slot the engine's index
demanded, and a backdrop carrying UI-shaped ghosts. Every structural gate passed. Nothing here is
style — each rule below is a specific way that happened.

**Rights first.** `art-extract-rights.mjs` is default-deny and there is deliberately **no** value of
`rights` authorising footage of a third-party game. Pointed at a game we do not own, **rungs 2–5 remain
available and rung 1 does not.**

## 1. Fix the rung, the attempt budget and the named fallback BEFORE attempting

Ladder, cheapest first: `extract from frames` → `code / procedural` → `CC0 Assets Library` → `cheap generative`
→ `premium generative`.

> *"Two attempts, then procedural" is a plan. "Keep extracting until it looks right" is the loop that
> produced this build.*

- Write the rung, the count and the fallback down **first**, per slot.
- On exhaustion, **drop a rung**. Never ship a bad crop because it will be replaced later:
  **replaceability buys latitude on accuracy, never on quality.** A drawn glyph in its own file beats a
  mangled crop, because the drawn one is one element in one file and swaps out cleanly.
- **Honest status: the attempt ledger does not exist.** There is no mechanism that refuses a rung once
  its budget is spent. Until one is built the budget is a convention the operator applies, and this
  skill says so rather than implying enforcement.
- Measure the fallback rungs **once** and record the result, including the negative — the CC0 Assets Library was
  queried, not assumed: the game's own element name (its tile) → 0 matches; `"panel frame nine slice window"` → 0; `"button"`
  → 12, all one pack of 35×38 flat vector against a ~110 px warm radial disc. A rung nobody tested is a
  rung that gets argued about every cycle.

## 2. Choose the source region: enumerate the contexts, pick the ISOLATED one

The 42 faces were cropped **from the board**, where faces abut with zero gap and higher layers occlude.
A fixed box over a cell contains neighbour pixels **by construction**. The tray showed every face
**alone, gap-separated, unoccluded, upright, at fixed pitch, on a flat ground** — and every matched face
passed through it.

For each element family, before extracting:

1. **Enumerate every context** the footage shows the element in. Elsewhere that might be a shop,
   inventory, preview, level-select or pause screen — **or there may be none**, which is a finding.
2. Pick the one where it is **isolated**: separated from neighbours, unoccluded, against a flat ground.
   In-situ is the last resort, never the default.
3. Record, **measured**, on the extraction batch's source-region declaration: `neighbourGap`,
   `borderFlatness`, `occlusionRate`.

**A sidecar's own recorded disqualifier must BLOCK.** In the failed run the disqualifying values were
already measured and written into the asset's own sidecar — *"background is not flat (border spread 69.2
> 14)"*, *"element runs to the crop edge (94% of the border survived the key)"* — as **notes**, and the
sweep ran anyway. Refuse a region whose gap is 0 or whose border spread exceeds the colour-key threshold.

**The best frame is often the last one before the element is consumed.** Sweep **for events** —
consumption, clearing, transition — and take the frames adjacent to them, rather than at a fixed
cadence. Those windows are short. *(Generalised from two instances in one game.)*

## 3. Prove the reference HAS the element before producing anything for it

A slot existing in your build is **not** evidence the reference has that element. Measure the region's
difference from **its own surround** against the capture's noise floor first. A corner-band slot was to
be replaced by a crop of the reference's own corner; measured, that crop rendered **11.9 luma below**
its surround — a bigger step than the +5.5 ghost it replaced — because in the reference those corners
sit **2.5 luma** from their surround. There is no distinct element there. The slot's correct content was
**continuity**, generated from the plate and feathered, measured after at −1.5 and −1.3.

## 4. Search for a fully-exposed frame before building any estimator

The backdrop consumed more effort than the whole rest of the art stage through repeated temporal
median/quantile passes and **still shipped UI-shaped ghosts**, while one frame in the recording shows
the board bare at full exposure (tiles covering 0.249% of the board region).

- **Prefer a direct cut to any estimator.** The replacement cutter *"CUTS and nothing else: no median,
  no quantile, no hole-fill, no resample"*.
- An estimator only **redistributes what was observed**. For regions never observed, more passes are
  structurally incapable of helping — they can only redistribute invented pixels. *"Never another median
  pass"* is a decidable stopping rule, not a mood.
- Run the exposure search first, report the best-exposed frame with its occlusion fraction, and
  **authorise** an estimator run only when the best exposure is below a threshold. Record the
  authorisation.
- **A coverage number must gate promotion.** The plate pipeline measured its own limits honestly and
  said so — 99.78% of the backdrop exposed somewhere, 0.22% never, `corroboratedFraction = 0.308` — and
  nothing re-asked whether a 30.8%-corroborated plate was fit to ship. Its holes were filled with its
  own median colour and shipped as an opaque PNG, and those boundaries **are** the ghosts. An honest
  number nothing reads is worse than none, because it creates the appearance of rigour. Hole-filling is
  a distinct recorded operation that carries the **pre-fill** coverage forward rather than erasing it.

## 5. Whatever produces art at scale is a COMMITTED script with a recorded invocation

The largest single art group in the build — **42 of 74 files** — came from a script that exists nowhere;
the game repo contained **0** `.mjs` files. The failure could not be caught by reading code and had to
be reverse-engineered from pixels. The rule was then written into the plan as its first stage — **and
the backdrop plate was subsequently produced by a scratch script too, and shipped, in the same work.**

- No scratch producers. **Including for "just one plate."**
- A shipped asset's provenance names a **committed producer path** and a **recorded invocation**, and
  the producer reproduces its output **byte-for-byte** from that invocation. Both committed replacements
  meet the bar (`72077e62…`, `651d0e61…`).

Committed producers this harness ships: `footage-unoccluded-sweep.mjs`, `art-plate-cut.mjs`,
`art-icon-cut.mjs`, `art-face-draw.mjs`, `art-tile-body.mjs`, `art-glyph-patch.mjs`,
`art-digit-recolour.mjs`, `jen-bake-surfaces.mjs`. Extend one before writing a new one.

## 6. Cluster to over-split, pick the MEDOID

- Bias identity clustering toward over-splitting: a merge **silently loses** an element; an over-split
  costs one human pass. A deliberately blunt distance turned 263 tray cells into 42 clusters, with the
  expected junk (dissolve bursts, a score popup, a crop of the logo) discarded by eye in one pass.
- **Never select a representative by sharpness or detail** — transient effects are high-frequency. A
  first rule that chose the sharpest instance systematically picked frames with match-effect particles
  drawn over the tile. Use **closest to the cluster centroid**.
- An occlusion test over connected components needs all three of: bbox unclipped; no occluder darkness
  inside the face; no foreign background inside the face **except where its bbox nests inside this one**.
  Without the nesting clause the rejection rate correlates with **element complexity** — 中 白 西 四 五
  enclose a pocket of background, and 中 scored 3.9% foreign while sitting on top of the stack with
  nothing above it. Before the clause: 23,649 instances and none of those glyphs. After: 47,499 and all
  of them. A bbox-size criterion alone **cannot see a corner occluder**.
- **Self-calibrate size from a local modal measurement.** Full face size was per *level*, not global
  (88×104, 97×116, 109×131). Take `(W,H)` as the modal component bbox over a local temporal window.

## 7. Identity binding is a SEPARATE mandatory step

**Where the engine addresses assets by a stable index or key, an extracted asset with no established
identity is worse than an empty slot — it is a confident error, and no pixel check detects it.** Had
every one of the 42 crops been pixel-perfect, the game would still have rendered the wrong glyph on
every tile, because nothing in the pipeline ever determined *which* face a crop was.

For a family carrying `indexAddressed: true`:

1. **An identity manifest** — one row per index: representative, crop, claimed identity, and a
   `{clip, frame, rect}` citation or `unknown-unfilmed`.
2. **A cross-check between two independently sourced observation channels**, whose **disagreement is a
   hard failure, not a tiebreak** (here: a 263-cell tray census yielding 42 clusters, against a
   full-rate board sweep yielding 44 representatives — different false positives by construction).
3. **A hash-pinned human naming stamp** — an approval artifact, never dressed as a test.

```bash
node .playdreams/scripts/art-crop-audit.mjs --manifest <identity.json> [--json <out>]
```

**No automated check separates a correct naming from a consistently-cited wrong one.** That half is
genuinely oracle-shaped. Say so; do not let a full manifest read as proof.

**A recorded refusal is a rule about a PROPERTY, not an anecdote about one asset.** This project refused
to crop ten score digits and wrote down why — *"knowing which digit each crop is requires OCR, and the
atlas is indexed by value; a mis-assigned crop renders the wrong number. That is a functional defect,
not a fidelity one"* — and drew them instead. The identical argument applied to 42 index-addressed tile
faces at four times the scale and was not applied. Put refusals in a **machine-readable ledger keyed by
the triggering property** (`indexAddressed`, `occludedInEveryFrame`, `animated`), and sweep every other
slot sharing it.

## 8. The inventory comes from the REFERENCE, not from your data model

*"The number 42 did not come from the reference at all — it is 9+9+9+4+3+4+4, the build's own model of a
tile face set."* The filmed levels used a subset. Derive the element inventory from what the footage
shows, then reconcile against the implementation's model; where the model demands more, **the surplus is
`unknown-unfilmed`**, filled at a stated lower rung and **stamped as such**.

- `unknown-unfilmed` is a **first-class rung the readiness verdict reports**, never hides.
- A slot claiming `extract` without a `{clip, frame, rect}` citation **blocks**.
- **An unfilmed element must never be quietly filled and left reading as extracted.**

## 9. What looks like one element can be two, and one of them may not exist

Before repairing a visual defect, establish which **file** the offending pixels come from — scene node
assignments and code-assigned exports both. A defect attributed to the wrong slot produces a correct fix
applied to the wrong file. One `count-badge` entity turned out to be two things (a disc plus a numeral
on a button; a bare numeral with no disc at all on a tile face — one texture slot versus zero), and two
"noise rectangles" in the backdrop were a separate slot the engine draws at the screen corners.

Record the **slot**, not the region, in every defect row. `art-scene-binding.mjs` resolves the chain.

## 10. A state's rendering is not its trigger

753 content-matched bright/dim tile pairs, 90% fitting one affine map with median r² 0.981 — statistically
impeccable, and attributed to the wrong cause. The reference darkens **nothing** in the locked state; its
neutral-bright board histogram is unimodal in all four gameplay frames measured, where a 0.7 tint would
put most of the mass in a second mode. Those dim pairs were a popup **scrim** and a single **rejected-tap**
tile. The build shipped a permanent 0.7 grey on every non-free tile and had no rejection feedback at all —
the darkening without the teaching.

**Measuring HOW a state renders never establishes WHEN it occurs.** A state claim needs two independent
observations — appearance and trigger — each cited to a frame where the other is controlled.
