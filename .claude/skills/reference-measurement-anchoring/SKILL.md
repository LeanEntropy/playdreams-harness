---
name: reference-measurement-anchoring
description: The citation and anchoring contract every measurement taken off reference footage must satisfy — the anchor a structure claim owes depends on its property (start-anchored for an initial count or budget, a registered span for anything a level reveals over time), a four-part frame reference, a recorded clip/resolution/aspect on any layout constant, a coordinate round-trip back to pixels, and residue decided from footage rather than by diffing an implementation. Use before taking any measurement from footage, and cite from any report that quotes one.
globs: [".playdreams/var/reference/**", "docs/**", "results/**"]
---
<!-- GENERATED from .playdreams/skills/reference-measurement-anchoring/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Anchoring a measurement

**"The right property on the wrong frame" is the single most repeated failure in the footage-to-game
exercise, and every instance was cheap to prevent and expensive to find.** This skill is the contract.

**What is a refusal and what is not, stated exactly** — this file used to claim "every rule here is a
refusal" while admitting two sections later that reports and comments had no enforcement, which made the
claim false. Now: every footage-derived number goes in a **measurement record**
(`reference-measurements.mjs`), and rules 1–5 below are enforced **on that record** — an id whose
citation is incomplete, whose layout entry has no aspect, whose structure claim carries the wrong anchor
for its property kind, or whose selector has no validity gate, does not validate. A GDD `[observed]`
claim must then cite a record id that exists and validates (`gdd-provenance --measurements`), so a
constant is traceable to a frame. **Not enforced anywhere:** the same rules written into a report, a
code comment, a commit message or a chat reply. Those remain judgement, and rules 6–10 are judgement
everywhere. **Rule 2's LATE branch is enforced in code:** `reference-measurements.mjs` checks
`spanRef`, `revealEvents` and `closure`, and refuses a LATE claim that stands on a single frame. What
gates that enforcement is the ledger's own `schemaVersion` — a v2 document is refused, a v1 document
is audited (every rule runs and reports its findings with a denominator, refusing nothing). Bumping
your ledger's `schemaVersion` to 2 is the act that engages enforcement.

## Before the rules — the five-step sequence

Work these five questions in order, before reaching for any specific rule below, and write down each
answer. Getting this sequence right is what makes the rest of this file usable rather than a table
you have to guess your way into.

| # | Step | The question you are answering |
|---|---|---|
| 1 | **Claim property** | What exactly is being claimed — a value, a bound, a rate, a limit, a negative? At what granularity, about which object, under which conditions? |
| 2 | **Observability model** | Through what channel could this property ever become visible in THIS footage — occlusion, rotation, parallax, destruction, an unoccluded container, a readout? If none: no sampling regime rescues it. |
| 3 | **Event/opportunity model** | What are the events at which the property is exhibited, and how many opportunities does the footage contain? A *"never X"* with zero qualifying opportunities is not evidence, it's the absence of the experiment. |
| 4 | **Required evidence pattern(s)** | Which of the six patterns below does this property need — and a property may need more than one. |
| 5 | **Closure criterion** | What would make this enumeration finished, and what observation would show it is not? Write it down before sampling, so *"I stopped looking"* cannot become *"there was nothing more."* |

**And whichever pattern step 4 lands on, every record owes one more sentence: WHY the chosen anchor is
a moment at which the property is actually observable.** Not "I used a late frame" but "the rear rank
is only exposed after the course in front of it opens, and this is the first frame in the level at
which it does." That sentence is what forces the anchor to be argued rather than assumed — apply it
beside any structure, count or shape claim, whatever specific anchor rule governs it.

### The six evidence patterns

Rules 1–10 below cover the mechanics of citation, layout and residue. This is the layer above
them — which KIND of evidence a claim needs before those mechanics even apply:

| Evidence pattern | Use it for | What it requires |
|---|---|---|
| **Snapshot** | a static, instantaneous fact — existence, layout, colour, a glyph box, render order | one valid frame + the four-part citation (rule 1) + a validity gate (rule 5) |
| **Transition bracket** | a one-shot change — an impact response, a UI state change, a reveal, an ease curve | before/during/after, with the *during* identified and any other change explained |
| **Phase-matched cycle** | anything periodic — spin rate, orbit, an oscillation | a baseline over a *whole number of cycles* between repeats of the *same* phase feature, on a feature the frame does not clip |
| **Reveal / accumulation census** | what a level contains, including what it hides — depth, content census, spawn budget | a named window, a reveal event naming the channel that exposed the content, a closure basis, and a stated population |
| **Boundary probe** | the LIMIT of a bounded resource — max lives, capacity, a fail condition | a frame showing the resource at its limit |
| **Persistence / settling window** | "this did not move" / "this settled" / "this is not mid-fall" | a window *longer than the disturbance that would have moved it*, with interval and duration stated |

A property can need two patterns at once — a census finds a candidate, only a persistence window
affirms it.

### Event-relative anchors

Prefer these over bare "early" or "late," because they name the actual reason an anchor is valid:

| Anchor | Means |
|---|---|
| **pre-action** | before the first action that could perturb the quantity |
| **post-reveal** | after the specific reveal that exposes the property |
| **terminal** | the level played to its end, content accounted for |
| **phase-equivalent** | at a named, repeatable phase of a cycle |
| **mid-event** | at a transient the level only exhibits briefly — a spawn burst, a chain reaction, a settling state |

## 1. A frame reference is `(clip, frame, extraction, fps)`

Ambiguous without all four. Twice — and the second time by two careful people at once — a citation that
was **correct** pointed at a different image, because two extractions of one clip used the same `f_####`
names: in a 162-frame sampled set `f_0040` is gameplay; in the 3,924-frame native extraction, frame 40
is t = 1.7 s and shows the title screen. Neither name carries its basis and nothing in either image says
which set it came from.

- The extractor **writes** the basis into an extraction manifest; never hand-type it.
- `reference-absence.mjs` and `reference-measurements.mjs` both refuse a citation missing any of the
  four parts, and `gdd-provenance --measurements` refuses an `[observed]` claim that cites no record.
  Apply the same rule to reports, code comments and test fixtures, where **nothing enforces it** — a
  bare `f_####` in a report is a defect, not a shorthand.
- The failure mode produces **plausible causal stories, not obvious errors**. The builder's first
  published explanation of that disagreement was wrong and confidently stated, and survived a round of
  review. That is why the fix is a refusal to emit rather than a reminder to be careful.

## 2. Assert the screen before you read anything off it

A measurement must prove the screen it stands on **from that frame's pixels**, not from its name.
Declare the expected element census (*3 discs in the bottom band, 2 in the HUD band*) and the expected
state readouts (*`Matches == 0`*), verify both, and **refuse to emit a number** when either fails.

`footage-level-anchor.mjs` is this gate for the level anchor — it decides whether a frame is a valid
EARLY (start) anchor. Treating it as more than that is the exact failure the next paragraph corrects:

```bash
node .playdreams/scripts/footage-level-anchor.mjs --frame <still.png> --calibration clip1
node .playdreams/scripts/footage-level-anchor.mjs --claim <claim.json> --calibration clip1 [--frames <dir>]
```

`--calibration` is required and has no default. `clip1` above is this corpus's clip 1, not a
general setting: each calibration is a box and a glyph lifted from one clip of one game, and the
wrong one reads a confident number off the wrong region. Run `--calibration` with no valid id to
see which ids exist.

**A structure claim's anchor depends on which property it is.** This used to be one unconditional
rule — "every structure claim must cite a start-anchored frame" — and the unconditional version is what
produced four confidently-wrong levels in this method's 3D extension, each citing a valid start-anchored
frame for a property the start frame is specifically built to hide. Split by property:

- **EARLY** (`initial-count`, `resource-budget`) — **must** cite a start-anchored frame:
  `startAnchored: true` with the progress readout cited as reading zero, or `remainderOnly: true`. A
  quantity counted from an observed segment measures the **remainder**, not the whole: "20 tiles,
  corroborated as 10 matches × 2" is only the level's authored size if the segment began at a level
  start. Generalises to matches, waves, collectibles, enemies, cards, object counts, and to **shape**
  equally, because a partly-played board is a subset silhouette of the authored one. This half of the
  old rule is unchanged and is still correct.
- **LATE** (`content-census`, `depth`, `capacity`, `termination`, `spawn-budget`, `reveal-order`) — a
  start-anchored frame is **exactly wrong**: it is the one frame the game guarantees hides the answer (a
  rear rank behind a full front course, a board that hasn't cascaded yet, a wave that hasn't spawned).
  These properties owe a **non-snapshot enumeration argument** instead, registered with
  `reference-spans.mjs` (`node .playdreams/scripts/reference-spans.mjs --file spans.json`):
  - a `spanRef` naming a span registered in `spans.json` — a single frame, however carefully cited,
    can never carry a LATE claim on its own. Registration procedure and the required fields:
    `reference-game-intake` Step 5.5;
  - `revealEvents[]`, each naming the channel (rule 11) that exposed the content and the frame at which
    it did;
  - a `closure{basis,note}` — `terminal-state` if the level was played to its end (the only basis that
    supports an exact value), `exhausted-reveals` if every available channel was run dry,
    `lattice-complete` for a fully-resolved bounded lattice (still a lower bound by construction), or
    `open` if the enumeration simply isn't closed yet;
  - a `population` naming what was counted.

  **Normally this lands post-reveal.** It does not have to: an early frame is legitimate when the
  reveal channel is available at t=0, independent of any future reveal — a rotating platform exposed by
  its own rotation, a container that was never occluded to begin with. What a landed check would refuse
  is the `startAnchored` **flag** and evidence that resolves to a single frame, never an early frame
  index as such — **and this is the rule to follow by judgement, not a live refusal today**:
  `reference-measurements.mjs` does not yet implement the LATE branch's checks (see the note at the top
  of this file). Follow it anyway; the code catching up doesn't change what's correct.

**Every record, either case, owes the one-sentence requirement from the top of this file:** why the
anchor it chose is a moment at which the property is actually observable.

- Declare a **progress readout** region at intake; an EARLY structure claim cites a frame where it
  reads zero, or is stamped `remainder-only`.
- Cross-check `items_at_start == consumption rate × completions` on an EARLY claim. Disagreement means
  the anchor is wrong.
- **Honest status:** neither check fired on the original corpus (the measurement *was* start-anchored at
  `Matches 0`, the debug selector was never activated, and 20 = 2 × 10 agreed). By the frozen-corpus
  rule they are **specified, not landed**, and need a corpus that exercises them.

## 3. Never express a reference measurement in your own coordinate convention without a round-trip

The one candidate defect behind the anchor finding: a geometry derived by projecting measured pixels
onto **the builder's** half-tile coordinate convention was correct in tile count and silhouette and
still landed on no authored level. **Convert back to pixels and re-check against the frame.**

## 4. Every layout constant records the clip, resolution and aspect it came from

Two captures at different aspect ratios are a **responsive-layout experiment already run**: the pair
yields per-element anchored-vs-centred and fixed-vs-scaling behaviour that neither contains alone. It
also has a hard limit — if both clips are taller than the design aspect, horizontal expansion is
`UNDETERMINED`, and the deriver must emit that rather than an anchor.

**A cross-clip layout difference is reflow until proven otherwise.** Never report one as a game change
without first ruling out the aspect change. A comparison that mixes aspects must refuse.

The same discipline for **level-themed** assets: a cut whose declared level disagrees with the frame's
own HUD is refused. A faithful cut of the right element from the wrong level shipped a cyan neon tray
rim onto a green level-1 screen — every fact needed was in the footage the whole time.

## 5. A frame-selection predicate needs a validity gate

A "how exposed is the backdrop?" test that counted dark-green pixels reported a **transition fade** as
100% backdrop; another clip's top-ranked "emptiest board" was the **Options panel** washing the board
green. Transitions and overlays are precisely the frames that maximise naive emptiness scores — and the
plate tooling had already rejected the naive luma test *in writing* before the same mistake was made
downstream.

Conjoin every content-based frame selector with `isNormalRenderState(frame)`: a known-lit region at
normal brightness, no full-screen overlay, band coordinates from the intake's declared HUD band.

## 6. Validate a mask against the background it sits on

An ink mask reading *bright and warm* returned the power-up **disc's own lighter inner face** instead of
the glyph on it — 51 px where 33–40 px was meant — and the icons shipped ~24% oversized. The same mask
was **right** on the HUD buttons, whose discs are flat. One instrument, correct on one family and wrong
on the other, and the two constants looked like a deliberate design difference.

- A mask declaration names its **foreground and its background class**, and the extractor asserts the
  background class scores **below** the foreground threshold on the same frame.
- A threshold on luminance alone cannot separate two things that differ in hue.
- **Corollary:** when a measurement yields **two values where the artefact suggests one**, suspect the
  instrument before recording a design difference. *(One instance; the weaker half of this rule.)*

## 7. Open the image behind every headline number

Three confident, wrong numbers in one pass were each caught only by opening the actual frame. **The
failure mode of pixel measurement is not uncertainty, it is confident wrongness.** Measurement helpers
emit the citation and an evidence sheet alongside the number so looking is one click. **The looking
itself is not automatable** and is not optional.

## 8. Re-derive a threshold before coding it

Numbers quoted from a report can be wrong. A smoothness check specified from a report's "2–11× smoother"
figures could not separate a ghosted plate from a real one: re-measured programmatically, 195 bare
patches gave min 0.28 / p05 0.47 / median 2.33 / max 5.27 — and the build's 0.82 sat **inside** that
range. The reference patches quoted in the report **contained tiles**, because they were selected by eye.

Select comparison regions with a **programmatic predicate**, publish the distribution rather than three
examples, and let the pinning test **recompute from the sample set** rather than hard-code a figure.
Threshold constants carry their derivation — sample count, predicate, quantile — in the source beside
them.

## 9. Residue is a footage question, never a diff against an implementation

"Is this feature residue?" asks whether the **observed behaviour supports it**. A residue check built by
diffing a generated build against a reference implementation fails in **both directions at once**, and
the two conditions coexist in one repository pair, so neither can be tuned out:

| condition | failure | reads as |
|---|---|---|
| shared ancestry | false negative — residue present in both | agreement, i.e. supported |
| heavy divergence | false positive — legitimate difference | residue |

An affordance that is reachable, or a config that is loaded, **without footage support** is
`unsupported-and-visible` and must be removed or disabled. One that is unreachable is
`unsupported-but-harmless` and is recorded. This is the one case where more access produces a **worse**
answer.

## 10. Take counts in-process, never through a shell pipe

`execFileSync` / a direct `spawn` pipe into Node. A count through a shell pipe or an unquoted glob is
suspect until re-measured: an unquoted glob in CI expanded top level only — 214 test files on disk, 200
visible, **14 silently unenforced**. A plan built on a truncated count is wrong in a way that looks
right.

## 11. Channels for seeing what a frame does not show

A frame with no depth cue and a camera that never moves does not mean an occluded quantity is zero —
it means the frame cannot answer the question. These are the channels that actually let hidden content
become visible, ranked cheapest-and-most-decisive first. Reach for the expensive ones last.

| Channel | What it establishes | What defeats it |
|---|---|---|
| `destruction-reveal` | an occupant became visible after a removal | does not separate *revealed* from *spawned in place* without an identity check tying the later occupant to something that was there before |
| `occlusion-order-change` | render order (which is drawn on top), never world depth on its own | a region-switched foreground mask reproduces the same pattern with no depth axis at all |
| `debris-trajectory` | a fragment whose resting place is unreachable within the front plane | cheap and opportunistic; easy to miss if you're not looking for it |
| `shadow-separation` | a cast shadow that detaches from its caster's front-plane footprint | any painted or offset-sprite shadow reproduces the same look with no real separation |
| `rotation-reveal` **[3D]** | true geometry — a rigid body that tumbles is its own turntable; a rotating platform turns the level past a static camera | only sees things that actually move; phase-dependent if read at a single moment — a level read at one rotation phase can look shallower or deeper than it is |
| `apparent-size` **[3D / perspective]** | projected size falls with distance under a perspective camera | speed, an authored lifetime scale curve, FOV, LOD and squash-and-stretch can all produce the same apparent-size change; **inert under an orthographic camera** |

**Reach for the cheap, decisive channels before the expensive ones.** On at least one corpus, seven
cheaper cues (impossible occupancy, a destruction-event count, occlusion between two same-family
bodies, out-of-plane rotation, photometric separation over a static lattice, an apparent-size ratio, a
second visible layer elsewhere) were sitting in frames already on disk before anyone reached for camera
parallax — the most expensive instrument on the list. The lesson generalises: enumerate the cheap cues
first, and stop as soon as one is decisive.

**The working direction is the opposite of the intuitive one.** The start of a level is the emptiest
evidence it offers about its own contents; the latest frames are the richest, because play has by then
forced hidden content into view. Enumerate from the end of a window and work backward — then track each
candidate hidden element back in time, because a genuine hidden element has no trajectory before its
reveal, while an element that merely toppled or shifted into view does.

## 12. A completeness ratio must name its population

Before trusting any "N of M" or "X of Y" completeness statement, ask: **what value could this ratio
have taken?** If the only possible answer is 100% — because the denominator is the method's own reach,
not an independently known total — the ratio is an **instrument self-report**, not a census, no matter
how careful the counting behind it was. "64 of 64 visible front-face cells" is honest; "64 of 64 cells"
silently drops the qualifier that makes it non-vacuous, and a document boundary is exactly where that
qualifier tends to get lost.

Name the population **inside** the ratio, not in a separate note a later reader can drop.

**A related, not-yet-built idea worth carrying forward `[PROPOSED — no check for this exists today]`:**
a measurement whose reported value equals the reach of its own instrument is automatically a lower
bound, never an exact value, whether or not the author remembered to say so — e.g. a census over a
64-cell grid that reports exactly 64 is reporting the grid's own size, not necessarily the true count.
Where this applies, treat the value as a lower bound even though nothing checks that mechanically yet.
