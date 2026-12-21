---
name: video-read
description: Read a gameplay video into a cited measurement record — frames with a stamped extraction basis, a layout of every screen's components, named windows, a measurements ledger where every number names the frame it came from and that frame is proven to exist, and the classified list of what the footage cannot answer. Analysis only; it produces the record and stops, and something else builds from it. Run on "read this video", "measure these levels from the footage", "here is a video of a few levels — what are they", "what does this clip tell us about the layout".
globs: [".playdreams/var/video-reads/**", "**/*.mp4", "**/*.mov", "**/*.webm"]
---
<!-- GENERATED from .playdreams/skills/video-read/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Reading a video into a measurement record

**The terminus is a cited record, and then you stop.** `/read-video` turns footage into frame-cited
numbers, component boxes, named windows and a classified gap list. It authors no game code, writes
no scene, touches no `scope-state.json`, issues no token and gates nothing. The build half belongs
to `/write-plan` → `/execute-plan`, which takes the hand-off block as input.

**Not Jen's `video-to-frames-import`.** That skill is end-to-end art production: an AI-generated
clip of one character goes in, a registered sprite animation comes out under `art/**` with playback
wired and a runtime gate green. This one reads a gameplay clip of a real game and produces data.
**Neither is a stage of the other**, there is no combined "video-to-game pipeline", and nothing here
invokes `jen-video-to-frames.mjs`, `jen-frames-atlas.mjs` or `emit-unity-sprite-anim.mjs` or writes
under `art/`.

Everything lands in `.playdreams/var/video-reads/<clip-id>/`. One clip, one directory, one
extraction basis, one registry.

```
video-read.mjs --help          the whole command surface
```

## The basis is yours to state, never the tool's to pick

`--fps`, `--width` and `--spans` are **required**. They are the measurement basis, and a caller that
picks them silently invents the very thing the four-part citation exists to make traceable. Ask the
user for them; do not default them.

- **`--fps native` is the recommendation.** A chosen rate is a decision about what you are allowed
  to find. On a real corpus, 163 + 156 pre-extracted stills lost to 8,567 native-rate frames: the
  single most informative frame — a bare board with the HUD lit — fell in the **gap** between two
  2 fps sampling windows, and a 1 fps dump concluded there was no title screen, which is 1.96 s
  long. A whole inter-level transition can be one frame.
- **`--spans whole` is a choice, typed.** It says the clip is one span. Say so deliberately.
- **A cap breach has one remedy: narrow `--spans`.** Never lower `--fps` to fit under a disk budget.
  That is not a way to make the read cheaper, it is a change to what the read can find.
- **"Absent" always means "absent at the sweep rate."** Every absence claim you write carries the
  rate; `absenceRateProblems` refuses one that does not.

## Step 1 — the measurement plan, before anything is extracted

Turn the user's `--what` into a written list, and keep it: it is what the absence list is derived
against later.

1. **Name each subject and its `kind`** — `count`, `structure`, `layout`, `colour`, `timing`. Prefer
   a count or a boundary to a duration wherever the question allows it (see *Corroboration*).
2. **Say for each what would make it readable** — which screen, which frame, which readout on it.
3. **Say what the clip plainly cannot show**, before you look. Those become gap rows, and a gap
   predicted before extraction is worth more than one discovered after a number was published.
4. **Record the provenance the record demands** — resolution, aspect, capture device, `buildType`
   (`shipped` | `debug` | `unknown`) and any debug affordance you can already see. A debug capture
   once carried an `LVL`/`LVLS` level-selector disc in every gameplay frame; read as real UI it
   becomes a game object for something the game does not have. Name it in `source.exclusions[]` with
   its box and the evidence that decided it. `unknown` is permitted and prints on the hand-off — it
   says the exclusion list may be incomplete, which is information.

## Step 2 — `init`, then `run`, and expect the refusal

```bash
node .playdreams/scripts/video-read.mjs init --video <path> --fps native --width native \
     --spans whole --clip-id <id> --what "<what to measure>" \
     --resolution 720x1280 --aspect 9:16 --capture-device "<device>" --build-type unknown
node .playdreams/scripts/video-read.mjs run --dir .playdreams/var/video-reads/<id>
```

`run` drives the sweep, the candidate spans, the camera classification and the two layout runs, then
consults `spanSetDecision`. **On essentially any real footage the first `run` refuses**, because
`selectionRequired` is true for *any* clip with more than one candidate span — not only a mixed or
ambiguous one. This is the normal path, not an edge case:

```bash
# read .playdreams/var/video-reads/<id>/analysis.json, show the candidate spans to the user
node .playdreams/scripts/video-read.mjs run --dir <read-dir> --select <span-id>,<span-id>
```

**The selection is typed by a human.** A composer that narrowed the spans itself would be choosing
the basis the citation exists to make traceable. Until it is made, the refusal is recorded as a
`coverage` gap and no measurement may stand on the affected spans.

The completed steps are remembered; `run` re-run skips them, `--force` re-runs everything. Resume is
by completed step and never by file existence — the layout analyser caches by existence, so an
interrupted run looks complete to the next one.

**No ffmpeg on the box:** the preflight's per-OS hint is reported verbatim and the read stops. There
is no fallback.

**Frames must live somewhere durable.** A read root under a scratchpad, `%TEMP%` or
`.claude/uploads/` grades every citation `volatile` — resolvable today, gone the day it is cited —
and the read can never be better than `unverifiable`. Use the default root.

## Step 3 — read the two grids before you read a number

`read.json.grids` names them, and they are **two different samplings of one video**:

| grid | what it is | what it may carry |
|---|---|---|
| `sweep` | the citation basis — real frames at your fps, on source presentation timestamps | every measurement citation |
| `layout` | the analyser's own CFR-resampled, downscaled analysis — component boxes only | `layoutRef: {screenId, componentId}` and nothing temporal |

Three rules, all checked:

1. A citation may only name a **sweep** extraction.
2. A record standing on a layout box must **also** stand on a resolving sweep citation.
3. **No arithmetic converts one grid to the other.** A `layoutRef` carrying `atS`, `tS`, `frame`,
   `fps`, `time`, `timeS` or `seconds` is a fail. On VFR footage the two timelines genuinely
   diverge, and `frames[].tS` in the manifest is the only mapping from a frame to a source instant.

A layout box is normalized against the **cropped** analysis frame; a sweep frame still carries its
letterbox. Un-crop in the analyser's own bar units first, then scale into the sweep frame's pixels —
never the other way. That order is what a 23/16-row letterbox once cost: every measured y shifted by
~0.046 against a 0.043 tolerance while nothing had moved, and it stalled a convergence loop for
three iterations. **The plateau was the instrument, not the game.**

Any layout with non-zero crop bars prints a warning: its boxes are comparable only to boxes measured
under the same crop.

## Step 4 — take the measurements

Author `measurements.json` by hand at `schemaVersion: 2`. **Never seed it from a template.**
`video-read.mjs template measurement|span|gap` prints to stdout for you to copy: the measurement
template is deliberately invalid in the fields that must be filled, and the span and gap templates
are fully-formed example rows from **another game's corpus** — seeding one puts a fabricated window
into a registry whose whole purpose is that a citation resolves.

Each record owes:

- **A four-part citation** — `{clip, frame, extraction, fps}`, `fps` a positive **number**, never a
  string. A bare `f_0040` is not a weak citation; it is not a citation. Two extractions of one clip
  put two readers on different images while both citations read as correct.
- **`instrument: {of, maximum, why}`.** A value at or above its own `maximum` is a **lower bound**,
  not a value, and is refused — declare `bound: "lower"` or use an instrument whose reach exceeds
  the answer.
- **`evidenceImage`** — the frame, on disk. The failure mode of pixel measurement is not
  uncertainty, it is confident wrongness, and the cheapest control is opening the frame.
- **A `screenDecl` declaration** (below).

Per kind: a `layout` claim also owes `aspect` and `resolution`; a `structure` claim owes a
`temporalProperty`; a `count` owes `countBearing`.

> **`kind: "ui-element"` is usable here, and it carries BOTH fields.** Its own rule wants `screen`
> as a *string* — the screen's inventory id or name — and the screen-identity precondition wants
> `screenDecl` as an *object*. They are different keys, so one record satisfies both: `screen`
> names the screen, `screenDecl` declares what the cited frame must show. A `ui-element` record also
> owes `element`, `role`, `box` {x,y,w,h} in SOURCE pixels, and `resolution`.

### The `screenDecl` declaration — prove the frame before reading off it

*"The right property on the wrong frame"* is the most repeated failure of the prior exercise: a tile
count on a frame with no evidence a level had started; two people measuring `f_0040` from two
extractions and disagreeing while both citations were correct; two art crops off a frame whose HUD
read **Level 2** in a game that themes per level. Every one of those citations resolved.

```json
"screenDecl": {
  "screenId": "screen-01",
  "census":   [{ "componentId": "screen-01-c02", "expect": 4, "label": "tile row" }],
  "readouts": [{ "componentId": "screen-01-c03", "reads": "Matches 0" }]
}
```

The census bands are components of **this read's own layout**; the readouts are strings **you read
off the frame**. Nothing here is a constant lifted from another corpus. A number emitted from a
batch whose census or readout failed is a fail, not a warning. An empty `readouts[]` is a permitted
answer; an absent one is not.

### Anchoring a structure claim — no calibrated instrument is involved

`footage-level-anchor.mjs`, `reference-measure.mjs` and `footage-unoccluded-sweep.mjs` are
**calibrated on the one reference corpus they were built against** — a specific mint-green digit in a specific box,
cream tile-body pixel classes, committed per-capture board bands. Pointed at other footage they
score a tray's glow stroke as a digit and refuse a frame that genuinely reads 0. **Do not run any of
them here.**

You do not need one. Whether a frame is a level **start** is decided by the record's own contract:

- `startAnchored: true` **plus** a cited `progressReadout` — the string you read off the frame, e.g.
  `"Matches 0"`; or
- `remainderOnly: true` — an honest measurement of what **remained** at the cited frame, which
  automatically becomes an `unfilmed` gap asking for the authored value.

It is never a silent initial count. If the game has no progress readout, or the footage holds no
start frame, say which of those it is.

### A count is not believed until it survives a scale change

Every `kind: "count"` record carries `countBearing` as a **boolean** — absent is a fail, `false` is
an accepted explicit answer. A load-bearing count (a capacity, a slot count, anything a plan turns
into an array length) additionally carries two readings:

```json
"countBearing": true,
"scales": [{ "width": 240, "count": 4 }, { "width": 720, "count": 4 }]
```

from the default-scale run and the native-scale re-run. **Agreement is a pass; disagreement is a
fail** — not a tie-break, and the finer reading does not win. The disagreement *is* the finding: the
count sits at the instrument's resolution limit, neither reading is published, and it becomes a
`resolution` gap. One scale only is `unverifiable`: one measurement of a count is not a count.

This is not theoretical. At the analyser's default 240 px a four-item shelf fused with the score box
and measured **five**; at native scale the same recording resolved four. On a first real run of this
tool, a row of four tiles read as **one** fused component at 240 px and four at 720 px. A capacity
error manufactured by the measurement is indistinguishable, in a gap list, from a capacity error in
the game.

**Long clips lose this channel.** The native re-run is capped (`NATIVE_MAX_MEGAPIXELS`); over the
cap it is recorded `skipped` with its arithmetic, and the only honest remedy is a **shorter clip** —
narrowing `--spans` cannot help, because the analyser ignores spans entirely. Every load-bearing
count then grades `unverifiable`.

## Step 5 — the absence list is half the deliverable

A read that reports only what it found is half a read. `absence-list.json` is authored by you and
validated by `absenceVerdict`; `video-read.mjs absence --dir <read> [--write]` lands the rows the
read's **own refusals** owe it and never creates the file — a seeded skeleton with null citations
turns an honest "no list yet" (`unverifiable`) into a malformed one (`fail`). The merge is by id and
never touches a row you edited.

Classify every gap, because the kind is what says who can close it:

| `limitKind` | closed by | in the shot list? |
|---|---|---|
| `resolution` | better pixels — a closer clip, a finer scale | yes |
| `coverage` | **new footage, and nothing else** | **yes — these ARE the shot list** |
| `unfilmed` | the element exists; this recording never showed it | yes |
| `observability` | **nothing** — world scale, collision shapes, mass, solver config, skeleton topology | **never** — research with a cited source, or `[assumed]` |

**Per element family, a coverage argument.** For every family the read enumerates, record the rule
the *game's own mechanics* enforce that guarantees the camera saw it, the event that discharges it,
and a four-part citation — or an explicit `noArgument`. The reference shape: *a tile must be
uncovered to be tapped, and a completed level means every tile was tapped, therefore every face was
fully visible at some moment.* That converts a search into a guarantee. Without one, "we looked and
did not find it" is an unproven claim wearing a fact's clothes. **Deriving the argument is judgement
and is not automatable; requiring one is** — read them, and do not let the exit code stand in for
having read them.

`requested` never closes a `coverage` gap: only footage **arriving** (`supplied`) does. The two
exits that are not footage each need a recorded `scopeReduction` naming what is being dropped.
Asking is not answering; asking and building anyway is the original failure with an extra step.

A gap may be `notApplicable` with a reason — *this game has no such element*. That row **stays** in
the list and in the tally, contributes nothing to `checked`, and prints in its own block. Dropping
it would make a read that answered nothing and a read that answered everything print the same line.

## Step 6 — `validate`, and what the colours mean

```bash
node .playdreams/scripts/video-read.mjs validate --dir <read-dir>
```

> **While any gap stands open, the read is `unverifiable`. Never `pass`, however many measurements
> validated.** A `[?]` does not grade the gap: the rule is binary, and how much was read is in the
> numbers on the verdict line and in the UNRESOLVED list, never in the colour.

| exit | status | meaning |
|---|---|---|
| 0 | `pass` | everything declared validated, every citation and `layoutRef` resolved from a durable read-owned root, every count corroborated, every gap `supplied` |
| 1 | `fail` | a record is invalid, a citation or span bound does not resolve, a number stands on an open gap, two scales disagreed, a screen identity refused |
| 2 | `unverifiable` | nothing measured yet, ≥1 open gap, a volatile or regenerable sweep, an unwitnessed frame set, a single-scale count |
| 3 | `absent` | a path the invocation **declared** is not there |

A well-formed level read carries **no** open gap on the level's account — the reader cites a frame,
reads the game's readout off it, declares `startAnchored`, and it validates. If one still comes out
`unverifiable`, look for the gap somebody wrote; the rule is not the cause.

**A dimension the read has no subjects for does not hold it below `pass`.** A read that declares no
`countBearing` record owes no second scale, and one whose numbers stand on frames rather than boxes
owes no grid join: those parts cast no vote at all. What still grades `unverifiable` is a dimension
that had subjects and could not be decided — one scale only, a citation that will not resolve — and
a read with **nothing measured**, which is `unverifiable` however clean everything else is.

`fail` and `absent` deliver nothing. **`unverifiable` still hands off, marked** — a read with real
numbers and one open question is the normal, honest outcome and its record is worth delivering.

## Step 7 — hand off

```bash
node .playdreams/scripts/video-read.mjs handoff --dir <read-dir>
```

Renders the block, stores it under `handoffs/`, and hashes the six records it stands on. It
**refuses** unless a `validate` was recorded against that same basis hash — a stale hand-off is
refused with "re-run validate", never rendered with a warning. `handoff --verify <file>` re-hashes
and names exactly which record moved since a block was delivered.

**Paste the block. Never reference it.** An `/execute-plan` dispatch gets the
text, plus the absolute read directory if it needs to open a frame. Return the block plus one status
line to the user and nothing else — no frame dumps, no raw JSON, no video.

The rules that bind whoever builds from it, stated in the block's own tail:

1. Every numeric constant the plan commits to cites an `M-###` from this read. A constant with no
   citation is a **design decision** and must be labelled as one.
2. Nothing in UNRESOLVED or NOT APPLICABLE is built as though it were measured. Pick a value, cite
   the gap id, and say in the plan that you picked it.
3. A layout box is meaningless without its recorded resolution, crop and aspect, and it belongs to
   the layout grid. A plan that re-expresses a box in the game's coordinates owes the round-trip
   back to pixels.

```bash
node .playdreams/scripts/video-read.mjs check-plan --dir <read-dir> --plan <file>
```

**`plan-lint` is the consumer that runs `check-plan` for you.** For every hand-off block a plan
pastes, it grades that read by IDENTITY — the `READ:` id, so an `M-###` valid in one read is never
checked against another's ledger — and a plan that declares a read with no read on disk is `absent`.
On the reference lane a `fail`, an `absent`, or an `unverifiable` citation BLOCKS the plan; off the
reference lane the same finding is advisory. Running it by hand still helps for a single read.
`check-plan` cannot tell whether the cited `M-###` is the *right* measurement for the constant beside
it, and its numeric-literal tally is a prompt to look, not a verdict. Both stay plan-review criteria.

## Two clips of one game are an experiment

A 20:9 device capture and a 16:9 desktop capture of one game yield per-element anchored-vs-centred
and fixed-vs-scaling behaviour that neither clip contains alone. Do the second read as its own read,
with its own clip id and its own basis.

> **`--related` is not a flag yet.** The hand-off renderer prints a RELATED READS block when
> `read.json.relatedReads[]` is populated, and nothing populates it — `init --related <dir>` is
> refused as an unknown flag today. So the pair is declared in prose, in the plan or the dispatch
> that consumes both blocks, and the rules below bind your judgement rather than a check.

- **A cross-clip layout difference is reflow until proven otherwise.** Reporting a moved box as a
  game change without first ruling out the aspect change is a manufactured finding.
- A layout constant from one clip is valid **at that clip's aspect only**.
- An axis no pair exercises is `UNDETERMINED`, never inferred. Two portrait captures say nothing
  about horizontal expansion.
- **Pairing elements across the two captures stays manual.** A wrong pair produces a confident
  anchoring rule.

## Corroboration — say which numbers have only one channel

> *A detector that cannot disagree with something is not evidence.*

Five wrong answers in the prior exercise were caught by two instruments disagreeing and **not one**
by a better algorithm. Where one instrument looked, the wrong answer was precise, repeatable and
passed every gate.

| measurement | channels |
|---|---|
| a citation resolves | **two, required** — the manifest join and the sha256 byte witness |
| a load-bearing count | **two, required** — default scale and native re-run |
| the extraction still resolves | **two, required** — source sha256 + frame count, and the sweep-state walk |
| a level-start anchor | **two, required** — the cited `progressReadout`, and the census check |
| a layout box's position | **one** — a second clip at another aspect is the second channel |
| a component's type | **one** — the analyser's own confidence, never upgraded by the record |
| the camera regime | **one, unbenchmarked** — feeds the span-set refusal only, never a measurement |
| a colour | **one, and compromised** — video is chroma-subsampled; a palette off a frame is a starting point |
| a duration | **one, and the sharpest gap** — prefer a count or a boundary |

And the honest limit on corroboration itself: two detectors reading the same wrong signal agree
perfectly. One prior measurement was taken inside the right region under the right name and was
still 2x wrong, because the detector folded two beats into one. Corroboration narrows this class; it
does not close it.

## The honest ceiling

- **A resolving citation proves the frame exists, is the one named, and still holds the witnessed
  bytes — never that it shows what the record says.**
- **The readout check proves ink, not text.** There is no OCR anywhere here. It verifies that the
  region you claim to have read a string off carries ink on that frame — not that the string is
  right.
- **`layout-native.json` is not in the hand-off's basis hash.** The six named records are, and
  `measurements.json` carries each `countBearing` record's `scales[]`, so an agreement or
  disagreement is still hashed — the native run's own document is not.
- **A resolving `spanRef` proves the window is the one the id names**, not that it is the right
  window for the claim.
- **Camera classification is EXPERIMENTAL and unbenchmarked.** Every threshold is a stated starting
  point. It feeds `spanSetDecision` — which fails closed on `unknown` — and nothing else. Do not
  promote it to a measurement.
- **The comparability check catches the instrument, not the game**, and its two runs are the same
  analyser: a shared blind spot survives both.
- **Anything the footage never exercises.** *"Never X"* with zero qualifying opportunities is the
  absence of evidence. Off-screen state, values that do not render (gravity, RNG tables, damage
  formulas, save format), sub-frame timing, the player's input, level identity vs level instance,
  and legality are all outside what any read can settle.
- **Completeness.** The read reports what it read. `mayClaimComplete` is false while any gap stands.
