# THE UI-FIDELITY RULE — a screen that exists but does not match is not done, and a screen that matches but is one flat image is worse

Read on demand. The always-on doctrine carries at most a pointer to this file, because doctrine is
loaded into every session of every project and has a byte budget.

**Director, 2026-08-15, verbatim:**

> "I want the screens and popups to look as close as possible to the ones in the reference game.
> location of UI elements, fonts face, size, and color, background art, buttons etc. make sure this
> is a directive also embedded in the workflow of the harness and not something local to this
> project."

and, on what the route is actually for:

> "the ability to get the target game as closer to the video source IS the target of this whole
> /start-from-reference feature… It DOES need to break and understand the elements correctly so they
> could be reskinned easily later (priority 1) but also have the generated initial skin be as close
> as possible to the game in the video (priority 2)."

It is the **sibling of THE MATERIALITY RULE** (`_materiality.md`), and the two are not the same
claim. Materiality asks *does this screen exist on disk?* — a presence check, true on every lane.
UI fidelity asks *is it built out of the right parts, and do those parts look like the reference?* —
and only the reference route can ask the second half, because only it has footage to compare
against. A screen that exists as a scene and looks nothing like the reference has satisfied the
letter of materiality and missed the point. Both rules must hold.

It is a rule for **Godot, Unity and Web alike**. Nothing below names an engine: a node is a node, a
box is a box, and a delta in pixels is engine-independent.

## THE TWO PRIORITIES, AND THEIR ORDER

**PRIORITY 1 — DECOMPOSITION. This is the capability being tested.**

A screen must be **broken into its real constituent elements**, each correctly identified, correctly
positioned, and **individually replaceable**. A shop screen is not "a screen": it is a background, a
title label, a row of purchase tiles (each an icon, an amount label and a price button), a close
button and a nav bar. Swap any one of them and the screen still works.

**PRIORITY 2 — the initial skin resembles the source**, as closely as effort allows: element
positions and sizes, font face/size/colour, background art, button geometry and styling.

**They are checked in that order, and priority 1 is not tradeable against priority 2.**

### The failure mode this rule exists to catch

> **A flat screenshot pasted as a background scores 100% on visual fidelity and ZERO on the
> capability.** It would look identical to the reference and be completely worthless — nothing
> reskinnable, nothing understood. **A naive pixel-comparison check would PASS it.**

That is the trap. Any fidelity check that only diffs pixels rewards the one build nobody wants, so
this one asserts decomposition **first** and refuses to reach the pixel comparison until the screen
is made of parts.

### Extracted or generated is a PRIORITY-2 question

Whether an element's skin is **extracted** from the reference or **generated** does not affect
priority 1 at all:

- An **extracted** button sitting in a correctly decomposed screen is **fine**.
- A **generated** button in a screen that is really one flat image is **not**.

Keep the two axes separate. Decomposition is about structure and replaceability; provenance of the
skin is about rights and art method, and it is governed elsewhere
(`reference-art-production`, `leakage-canary.mjs`, `art-extract-rights.mjs`).

**The harness rule remains: do not extract reference assets.** Measurement is not extraction —
reading that a button's box is `(x, y, w, h)` at a stated source resolution, and that its fill reads
some hex value, produces a *number*, and a number is not the reference's art. A project that has been
granted an extraction exception records that in **its own** `docs/director-decisions.md`; it is a
project decision and it never relaxes anything under `.playdreams/`.

## What every named screen and popup owes

The enumeration is **derived, never listed**. The screens and popups come from the screens
flowchart's own inventory table — the same table `materiality.mjs` reads. The **elements** of each
come from that screen's own `| Element | … |` table in the flowchart's per-screen detail section
(mined by `elementInventory` in `ui-screen-verdict.mjs`; only a heading of the shape
`### S2 — Home` opens a section, so a table under an unrelated heading belongs to no screen and is
never mined). A hardcoded element list would be a second source of truth that drifts from the design
the moment the design moves, and worse, would make the check pass for a screen it had never read.

Per element, the design owes:

| Property | Priority | What must hold |
|---|---|---|
| Role | 1 | one of `background` `label` `button` `icon` `container` `nav` (`UI_ELEMENT_ROLES`, `reference-vocabulary.mjs`) |
| Separability | 1 | an individually addressable node/asset in the screen's scene, named for it |
| Measured box | 1 & 2 | position and size in source pixels, at a recorded source resolution |
| Font | 2 | face, size and colour of the text it carries |
| Background art | 2 | the plate behind it, in the same place at the same size |
| Button styling | 2 | geometry (box, corner radius, ribbon/banner) and fill/border/label |

## FIDELITY IS VERIFIED BY COMPARISON, NOT ASSERTED

"It looks close" is not a finding. The contract is:

1. **Measure the reference.** One `ui-element` measurement record per element, in
   `.playdreams/var/reference/measurements.json`, carrying the screen/popup id, the element name,
   its **role**, the box in **source pixels**, the **source resolution the box was measured at**,
   and the usual four-part `(clip, frame, extraction, fps)` citation. Colour and font size are
   optional — declare them when the footage resolves them, and then they are checked too.
2. **Capture our render** of the same screen.
3. **Measure the same landmarks in our capture.**
4. **Report per-element deltas** into `.playdreams/var/reference/ui-comparisons.json` — one record
   per element, naming the measurement id it is a comparison *of*, the capture it came from, the
   rendered box, the per-axis delta and the worst-axis delta.

### The three tolerances

| Default | Value | Why it is its own number |
|---|---|---|
| `DEFAULT_TOLERANCE_PX` (box) | **6** source px | A measured precedent from one 2D corpus — 13 landmarks, ≤6 px worst case — **not a law of nature**. A route on a different dimension or capture resolution states its own and says why (`--tolerance`). |
| `DEFAULT_COLOUR_TOLERANCE` | **8** per channel, 0–255 | Wider than a display's quantisation, narrower than a hue anyone would call "the same colour". |
| `DEFAULT_FONT_TOLERANCE_PX` | **2** px | A font-size delta is a scalar on a small quantity: 6 px of slack on a 34-px glyph is 18%, which is a different typeface's worth of wrong. |

**ONE ARTIFACT SATISFIES ONE ELEMENT.** Matching is a one-to-one **assignment** (`name-match.mjs`),
not a filter: a measurement and a node each satisfy **at most one** element, and two elements
resolving to the same measurement or the same node is a violation **naming both**. The first version
matched with a bidirectional substring and consumed nothing, so a single record `element: "badge"`
plus a single node `Badge` satisfied *two different* badge elements — and the report read "decomposed
into 2 individually addressable element(s)", a false statement of fact, exit 0. Nobody had to lie;
generic naming was enough. The same assignment matches **one scene file per inventory entry**, and a
scene-name collision is reported per screen rather than silently resolved.

**The delta is DERIVED ALL THE WAY DOWN — there is nothing left for an author to type.** The
`capture` must exist on disk and its own pixel dimensions must equal the declared
`captureResolution`. The **rendered rect is READ from a capture-time node-rect dump**
(`<label>.rects.json`, emitted beside the PNG by the capture runner `run-capture.mjs` **on the same
frame** — a rect read on a different frame is a rect of a different picture). `deltaPx` and `worstPx`
are then computed from it, so they are **optional restatements**: state them and they are checked
(against `AGREEMENT_PX`, half a pixel — more than that is a hand-written figure standing where a
computation belongs), omit them and nothing is lost. A typed-in zero beside a 40-px delta is the exact
shape of the vacuous pass this whole route exists downstream of, and it is now unreachable rather
than merely refused.

A comparison therefore names `renderedFrom` (the dump) and `node` (which node in it). Fail-closed on
every step: no dump, an unparseable dump, a dump that does not STATE its pixel space, a dump of a
different picture (its `image` must equal `captureResolution`), a node the dump does not carry, a
node **name** it carries more than once (name it by PATH — a real scene has three `Icon`s), and a
node that was **not visible** in the captured frame. That last one is not hypothetical: it fired on
the first real capture the rule was ever run against.

**A COMPARISON TOLERANCE IS NEVER TIGHTER THAN THE DECLARED UNCERTAINTY OF THE THING COMPARED.**
A reference that moves 5× the tolerance it is checked against cannot be checked to that tolerance —
a green tick would mean the comparison sampled a lucky frame, not that the build matches. That is a
false pass with a number attached, and the uncertainty would have migrated out of a declared field
and into the tolerance, where nothing states it. So a `ui-element` record may declare its own
uncertainty (`UNCERTAINTY_FIELDS`) and is judged against **that**:

| Field | Meaning |
|---|---|
| `boxUncertaintyPx` | how far this box's own value is uncertain, in source pixels |
| `boxUncertaintyProvenance` | `measured` or `assumed` — **defaults to `measured`** |
| `plateau.stabilityPx` | for a value sampled over a stable interval, how far it wanders across it |
| `plateau.provenance` | `measured` or `assumed` — **defaults to `assumed`**, because a plateau nobody characterised is an assumption |

Four properties, and they are what keep it from becoming a dial that decides its own verdict:

1. **It is a FLOOR, not an override.** `max(default, declared)` — it may only *loosen* a check,
   never tighten one below the global default. A declared 2 px does not buy a 2 px check.
2. **The widest declared uncertainty wins.** Two fields disagreeing about what is knowable are not
   averaged, and the narrower one cannot buy back precision the other says is absent.
3. **Every widened tolerance is NAMED per element in the output** (printed `~`, under satisfied
   verdicts too, and counted as `loosenedTolerances` on the summary line). An element judged at
   30 px and one judged at 6 px must not print identically: a reader has to be able to see that a
   pass was cheap.
4. **A tolerance bought by an `assumed` uncertainty is `epistemic: "unknown"`, not a clean pass.**
   The pass rests on an assumption, and that is a different fact from one earned at a measured
   tolerance. Refusing an assumed uncertainty outright was rejected — it would judge a wandering
   reference at the tight default, which is the defect.

A comparison record may restate the reference's uncertainty as `referenceUncertaintyPx`, but may
not *contradict* it, and may not invent slack a record does not claim — a comparison computed
against a narrower uncertainty than the record declares was computed without knowing what the
reference could support.

> **Measuring an uncertainty does not remove it — it BOUNDS it and makes it statable**, which is the
> whole reason it is allowed to set the tolerance. A `±` that lives only in a `notes` string is an
> uncertainty nothing can enforce; only the structured fields above are read.

**A box must be inside the frame it declares** (2% overshoot allowed for an element clipped at the
edge). A box parked far off-frame satisfied every field check and evaded the full-bleed coverage
test by not being in the picture.

**"No engine project" and "no scene for this screen" are DIFFERENT verdicts.** The `engineProject`
concept consults `spec.markers` (`project.godot`, `ProjectSettings/ProjectVersion.txt`, …) *before*
anything looks for a scene. Without an engine project nothing is enumerated at all, so every screen
is `epistemic: "unknown"` — *nobody looked* — and with one, a screen with no scene is a plain
violation naming the missing file: *we looked and it is not there*. An earlier version asked only the
second question, so the condition the check exists to catch read as the ordinary miss.

**A `[node …]` line is a DECLARATION, not text.** It is anchored to both ends of its own line and
must declare a `type`, a `parent` or an `instance` — so a comment, a string property value and a
dead declaration are not nodes (`NODE_PATTERNS`, `ui-scene.mjs`). An *instanced* sub-scene carries no
`type=` and is counted, because it is the best form of decomposition this check exists to reward.

## WHERE THE FOOTAGE CANNOT RESOLVE A DETAIL

It is `[unknown]`, with a **remedy** and a **declared assumed value** — never a silent guess.

A `ui-element` record may declare `unresolved: true`, and then it **must** carry:

- `remedy` — what would resolve it (the shot to film, the frame to re-extract, the screen to open).
- `assumed` — the value the build is using meanwhile, stated as an assumption.

Such an element is **outstanding work**, not a pass. That is the treatment the absence list gives a
coverage gap, for the same reason: a question nobody could answer must not be filed beside one that
was answered.

**`unknown` IS NEVER A PUBLIC STATUS HERE.** `concept()` normalises it: every undetermined concept
reports `status: "violated"` with `epistemic: "unknown"` as a separate field (printed `[?]`).
`unknown` as a status was safe only while every present *and future* consumer remembered to treat it
as blocking — a prose guarantee, and prose guarantees are what this whole family of checks exists
because of. The safety now comes from the status; the information survives in the second field.
(The sibling `materiality.mjs` still reports `unknown` as a public status and counts it as a
violation — see `_materiality.md`. Do not assume one shape from the other.)

## THE CEILING — under-writing the element table

Expectations are derived from the flowchart's element tables, so **a screen whose table lists 3 of
its 9 real elements passes cleanly at 3/3.** Nothing in this check fixes that: it is the honest
ceiling of deriving expectations from a document, and it needs no defect and no bad intent. What the
check *can* do is stop the input being silent, so the summary line reports **`ELEMENT TABLE ON n OF
m`** screens as a first-class number beside the violation count, and prints a `RECALL SOURCE` line
naming how many screens derived no expectation at all. Read it as the bound on the recall claim, not
as a pass.

## How it is enforced — and the property that matters most

```
node .playdreams/scripts/ui-fidelity.mjs [--root <dir>] [--docs <dir>]
     [--measurements <file>] [--comparisons <file>] [--tolerance <px>] [--json <out>]
node .playdreams/scripts/ui-fidelity.mjs --template     # a comparison-record skeleton
```

Exits 0 only when every concept is satisfied; an unrecognised flag or a non-numeric `--tolerance`
exits 2. Four **ledger-level** concepts run first — `engineProject`, `screenInventory`,
`measurementLedger`, `comparisonLedger` — and then, for every screen and popup the inventory names,
**four stages in priority order**, the first failing one being the verdict:

1. **`scene`** — a scene/prefab exists (materiality owns this; restated so a per-screen verdict is
   self-contained rather than pointing at another report).
2. **`decomposition`** *(priority 1)* — every element the flowchart names has a `ui-element`
   measurement declaring a **role** and a **box at a recorded resolution**.
3. **`separability`** *(priority 1)* — every element is an **individually addressable node** in that
   scene, and the screen is **not one flat image**: a scene carrying fewer addressable nodes than the
   design names elements (`MIN_SEPARABLE_NODES`), or whose only substantial element covers
   `FULL_BLEED_COVERAGE` (90%) of the frame, is a violation **however well it matches**.
4. **`skin`** *(priority 2)* — a comparison record per element, with box, colour and font-size
   deltas within tolerance.

**FAIL CLOSED, AND THIS IS THE WHOLE POINT. No element inventory ⇒ VIOLATION, never exemption. No
measurements ⇒ VIOLATION, never exemption.** An unmeasured screen must never read as compliant. That
is the shape a gate takes when it opens with `if (!isEngineProject) return {block:false}` and then
sits inert for a whole project's life, disarmed by the exact condition it existed to catch. Unknown
engine, no engine project, an unreadable flowchart, a screen with **no element table**, an absent or
unparseable measurement ledger, a validating ledger holding zero `ui-element` records, an element
with no measurement, a measurement with no comparison, a comparison ledger declaring zero
comparisons — every one is undetermined or violated, and both are outstanding work.

**It enforces RECALL, not only precision.** The failure this route kept producing is that every
artifact enforces precision and none of them enforces recall — the scraper never asks how many
sections it read, the measurement schema never asks how many frames. So this check does not ask "are
the measurements you took correct?" It asks **"is every element the design names measured, and is
every one of them separately addressable?"** A screen whose element table is missing is undetermined
rather than silently owing nothing. "Some measurements exist" is not an answer it accepts.

**The one narrow exemption**, stated so it is not mistaken for a loophole: a screen the inventory
records as `[unknown]` — never filmed, never opened, possibly not a screen at all — is **excluded
and reported**, exactly as materiality excludes it. An element row whose *element name* carries
`[unknown]` is excluded the same way; an element whose *behaviour* is unknown is **not** — it is on
screen, its box is measurable, and it is owed.

### Three wiring points

1. **`workRemaining`** — every violation is outstanding work (`uiFidelityWork` feeds
   `reference-work.mjs`, stamping `source: "agent-extensions/_ui-fidelity.md"` on each row), so
   `reference-stages.mjs` reports **`mayFinish: false`** while any screen is undecomposed or
   unmeasured.
2. **`reference-route.mjs`** — the `uiFidelity` row is a declared check with **no `needs`**, so there
   is no argument to omit and therefore no path to a silent N/A. It is in `COMPLETION_CHECKS`, so
   completion is unreachable while it fails.
3. **The measurement ledger itself** — `reference-measurements.mjs` refuses a `ui-element` record
   missing its screen, element, role, box, source resolution or citation, so an under-specified
   record cannot be the thing that satisfies the check.

### Where the code lives

`ui-fidelity.mjs` is the orchestrator and the CLI. The parts it composes: `ui-screen-verdict.mjs`
(the element-table mining, the four stages, `concept()`), `ui-comparison.mjs` (the comparison index,
the derived delta, the uncertainty floor), `ui-scene.mjs` (`NODE_PATTERNS`, scene-node parsing),
`name-match.mjs` (the one-to-one assignment), `materiality.mjs` (`ENGINE_ARTIFACTS`, `findDocs`,
`screenInventory`, `walkFiles`).

## The `ui-element` record

```jsonc
{
  "id": "M-002",
  "kind": "ui-element",
  "what": "Primary action button on the lives popup",
  "screen": "P1",                       // the screens-flowchart inventory id (or its name)
  "element": "Button 1",                // the element table's own name for it
  "role": "button",                     // background | label | button | icon | container | nav
  "box": { "x": 292, "y": 1470, "w": 586, "h": 118 },   // SOURCE pixels
  "resolution": "1170x2532",            // the resolution the box was measured at
  "citation": { "clip": "clip-05", "frame": "…f_00232.png", "extraction": "clip-05@native/59.94fps/1170x2532", "fps": 59.94 },
  "node": "ActionButton",               // optional — the node/asset name, when it differs from `element`
  "boxUncertaintyPx": 12,               // optional — how far this box's own value is uncertain; a FLOOR under the tolerance
  "plateau": {                          // optional — for a value sampled over a stable interval
    "frames": "f_03252..f_03268", "sampledAt": "f_03260",
    "stabilityPx": 30,                  // how far it wanders across that interval — sets the tolerance
    "provenance": "measured"            // measured | assumed (DEFAULT); `assumed` makes the pass undetermined
  },
  "colour": "#3fbf4a",                  // optional — checked when declared
  "fontSizePx": 46,                     // optional — checked when declared
  "evidenceImage": ".playdreams/var/reference/frames/p1/action.png"
}
```

`value` may be omitted on a `ui-element` record: **the box IS the value**, and a `value` restating it
would be a second copy free to disagree with the first.

## The comparison record

`.playdreams/var/reference/ui-comparisons.json` — `ui-fidelity.mjs --template` prints one.

```jsonc
{
  "screen": "P1",
  "element": "Button 1",
  "measurement": "M-002",               // must exist, and its screen/element must agree
  "capture": "Game/screenshots/p1.png",       // MUST EXIST; its own pixel dims must equal captureResolution
  "captureResolution": "720x1280",            // the scale the derivation is computed in — read, not decorative
  "renderedFrom": "Game/screenshots/p1.rects.json",  // the capture-time node-rect dump
  "node": "ActionButton",                     // which node in that dump
  // Everything below is OPTIONAL and DERIVED. State it and it is checked (within half a pixel);
  // omit it and nothing is lost. Nothing here is a number you type to make a comparison pass.
  "deltaPx": { "x": 2, "y": 2, "w": -2, "h": 0 },   // SOURCE pixels — derived from the dump's rect
  "worstPx": 2,                                     // max(|deltaPx|) of the DERIVED deltas
  "renderedColour": "#3ebe4a", "colourDeltaMax": 1, // required when the measurement declares `colour`
  "renderedFontSizePx": 46, "fontSizeDeltaPx": 0    // required when it declares `fontSizePx`
}
```

**The pixel space is the measurement's own SOURCE frame**, and the transform is *performed* rather
than assumed: the rendered rect is scaled by `source ÷ capture` into source pixels before
differencing, so the tolerance has a defined coordinate transform instead of an implied one.

**WHICH SCALING MODEL — and this is a real open question, not a detail.** Deltas are computed by
scaling the rendered rect **per-axis**, `sx = sourceW/captureW` and `sy = sourceH/captureH`. That is
a **normalized-position** model: it asserts an element 6% from the top of the reference belongs 6%
from the top of ours. When the source frame and the capture viewport are **not the same aspect**,
`sx ≠ sy`, and a single uniform scale factor would be right on one axis and badly wrong on the other.
The alternative model — one uniform factor on both axes, our shorter viewport simply showing less of
a taller screen — is equally defensible for a `keep_width` stretch project, and it gives different
answers. The symptom of an unsettled model is a comparison where x/w agree within a few pixels while
y/h are tens of pixels out: that gap is the model choice, not necessarily a layout bug. **Whoever
generates comparisons must settle which model the project compares under**; the code implements the
normalized one and says so rather than implying it.

**What is still asserted rather than derived.** `colourDeltaMax` and `fontSizeDeltaPx` are still
numbers an author types — nothing samples the capture's pixels inside the rect. The rect needed to do
it now exists, so the work is possible; it has not been done, and until it is, a colour or font
comparison carries the epistemic status the box comparison used to.
