<!-- on-demand: How to READ a reference video — the three modes of looking (single frame / contiguous
run / spread samples), the tier system (universal / dimension-or-genre / per-game) and its promotion
rule, the timescale rule for "far enough apart", the anchoring split (EARLY vs LATE properties — the
authoritative statement is `reference-measurement-anchoring` rule 2, this file carries the reasoning),
a ranked technique catalogue for reading content a frame hides, and the failure taxonomy. Read before
taking any behaviour, geometry, VFX, level or shading claim off footage. The route that surrounds it is
`_reference-lane.md`; the citation and anchoring contract every number must satisfy is the
`reference-measurement-anchoring` skill. -->

# Reading a reference video

`_reference-lane.md` says *build against the video, not the codebase*. This says **how to read the
video** — how a mechanic, an animation, a VFX, a level layout or a shading model is recovered from
pixels, what each way of looking can and cannot answer, and how a probe built for one reference game
becomes a method the next one inherits.

**Nothing here assumes a fixed clip count, naming scheme, resolution or frame rate.** A project may
supply one clip or many; the method applies per-clip and composes across however many a project
actually has. Where a rule needs a number from the footage (a frame rate, a resolution), it is always
the number *this project's clips measured*, never an assumed one.

**The governing asymmetry, and it is the thing to internalise:** every instrument built against
reference footage tends to enforce **precision** and none of them, by default, enforces **recall**. A
method that only audits precision converges on a small set of impeccably-sourced true statements and a
silent, unbounded set of unasked questions. So the expensive errors a footage-derived build tends to
make are not sloppy measurements. They are **correct numbers about the wrong subject**, and **questions
nobody asked**. Both are invisible to a validator that checks only the numbers you did write down.

**This method has been checked by an adversarial second reader**, briefed to construct concrete cases
where an agent follows it correctly and still reaches a confident wrong answer. Several rules below were
defeated by that process — some of them rules this document had promoted to Tier 1 — and are stated at
the strength the review left them, not the strength they were first drafted at. Where the review's fix
is judgement rather than a checkable refusal, it says so.

**One correction postdates every other rule here and overrides anything it conflicts with: §4.1, the
anchoring split.** *A level is a temporal object, not a spatial snapshot* is a later finding than the
rest of this document, and it defeated a Tier-1 anchoring rule this file used to state unconditionally.
Read §4.1 even if you skim everything else — it is the single most expensive correction in this method's
history, and it is now the current rule, consistent with `reference-measurement-anchoring` rule 2.

---

## 1. Three tiers — and the only question that assigns a tier

Every rule, probe, threshold and script in this method sits in exactly one tier. The tier is not a
measure of how good it is. It is **the narrowest assumption it still makes about the reference**.

| Tier | Holds for | The assumption it is allowed to make | Lives in |
|---|---|---|---|
| **1 · UNIVERSAL** | any reference video of any game | only that there is a video, with frames, at a known rate | this file, `reference-measurement-anchoring`, the `reference-*` skills, `reference-measurements.mjs` |
| **2 · DIMENSION or GENRE** | every 2D game · every 3D game · every game of genre G | *"the play field is planar"*, *"the camera is fixed"*, *"pieces are destroyed one at a time"* | per-dimension sections marked **[3D]** or **[2D]** in this file and the reference skills; genre entries in `footage-clip-catalogue.mjs`; `capability-matrix.mjs`'s dimension-gated dimensions |
| **3 · PER-GAME BESPOKE** | this reference, this build | anything — a specific probe coordinate, a specific level's specific lattice size | the project's own `.playdreams/var/reference/` measurement ledger, whose `selector` fields carry this |

**The assigning question, asked in this order:**

1. *What must be true of the reference for this to work?* Write the assumption down as a sentence. If
   you cannot, the probe is not understood well enough to tier.
2. *Is that sentence true of every game?* → Tier 1.
3. *Is it true of every game of one dimension, or of one genre?* → Tier 2, and **name which**.
4. *Otherwise* → Tier 3.

**The consequence that is easiest to get backwards: a Tier-1 principle very often has a Tier-2 or Tier-3
mechanism.** The principle *"self-occlusion is not the same as occlusion by an unrelated object"* is
universal. Its 2D mechanism — connected-component bounding boxes, with foreign background allowed only
where its bbox nests inside the target's (see `reference-art-production`) — is Tier 2, and does not
survive to a mesh. When you promote, **promote the principle and re-implement the mechanism**; carrying
the mechanism up is how a 2D assumption ends up in universal doctrine wearing a general name.

### 1.1 "2D vs 3D" is the wrong axis, and using it as one is a category error

**"2D" does not mean "no depth."** A layered board game has occlusion, layer order, and reveal-as-you-
remove — `reference-verification` already names the layered-level stage as introducing exactly the
occlusion that can contaminate a naive crop.

But the fix is not *"remember that 2D has depth too."* **A single `2d | 2.5d | 3d` field cannot select a
technique**, because it conflates four independent properties. Concrete failure shape: a pseudo-3D
racer whose cars are 2D sprites but whose **scale is the depth coordinate**, computed continuously from
road-space distance — overtaking, collision windows and lane width all read off that scalar. An agent
that resolves `2d → depth is layer index` models discrete layers or a screen-y sort and gets closing
speeds, collision timing and opponent spacing wrong.

**Declare four axes, not one.** Only the last selects depth technique:

| Axis | Values (indicative) | What it governs |
|---|---|---|
| `assetRepresentation` | sprite · billboard · mesh | crop/extraction technique, art production |
| `cameraProjection` | orthographic · perspective · fixed-2d · mode-7/pseudo-3d | whether apparent size means anything at all |
| `worldStateDimensions` | how many axes gameplay state actually has | collision, physics, level authoring |
| `depthEncoding` | none · layer index · sort key · sprite scale · world z | **the depth technique** |

These cross freely: orthographic 3D (apparent size is constant — the depth ruler is *inert*),
perspective 2D (sprite scale *is* depth), isometric (`worldStateDimensions` 3, `assetRepresentation`
sprite), first-person (depth exists and is almost never directly observable). A Tier-2 rule must name
which axis it keys off; *"this is a 3D technique"* is not a tier assignment, it is an abbreviation of
one.

---

## 2. The promotion rule — how a bespoke probe becomes doctrine

Most of what a reference game teaches belongs to that game. This is the test for moving something up a
tier.

### 2.1 The test

**Not** *"was this useful?"* — everything that shipped was useful. The test is:

> **Would this still be true for a game we have not filmed yet?**

Applied to a probe, that decomposes into four conditions. **All four**, not a majority.

1. **The assumption is stated, and it is one tier up.** §1's assigning question, written out. A probe
   whose assumption you cannot state does not promote — it is not understood, only working.
2. **It has fired across a named INDEPENDENCE DOMAIN — not merely on a second subject.** *n=1 is a
   tool; n=2 is a method only if the two subjects do not share the assumption being generalised.*
   Concrete failure shape: a probe that recovers character art from isolated UI portrait crops fires
   cleanly on two different portraits — **both authored from the same marketing renders**. It promotes
   to "2D games", and on the next game the roster portraits are separately retouched illustrations with
   different silhouettes from the battlefield sprites. Every condition passed; the extraction is clean,
   repeatable and validator-approved, and it is simply the wrong asset family.

   So the second firing must differ in a **declared domain** — project · engine · asset pipeline ·
   authoring source · recording source — and the nomination names which. **Honest ceiling:** code can
   check that two declared domains differ. It cannot discover undeclared common ancestry, and a frozen
   bad corpus authored by the check's own author tests anticipated syntax, not external validity. This
   condition raises the bar; it does not close it.
3. **It refuses something.** A check that has only ever passed has demonstrated nothing. Promotion
   requires the **frozen-corpus rule** from `reference-verification`: the promoted check must be landed
   against a hash-pinned bad corpus where it **fires first, then passes** on the good one. A check that
   has never fired on a real corpus is honestly stamped *specified, not landed*, not *enforced*.
4. **Its ceiling is written down beside it.** Every enforced check in this method carries a stated
   limitation (§7). A promoted probe without one becomes a check the next project trusts further than
   its evidence supports — a wiring gate that checks a slot is filled reading as a claim that the art
   resembles the reference, when it never measured resemblance at all.

### 2.2 What promotes, what does not

- **Never promotable: a number.** A reference game's own ball radius, its face ratio, its module size,
  its downscale factor, a probe's pixel coordinates. n=1, game-bound. A number promoted becomes a
  hardcoded constant that the next project cannot tell apart from doctrine. Numbers stay in the
  project's own measurement ledger.
- **Never promotable: a threshold, unless its DERIVATION travels with it.** A threshold is a number.
  `reference-measurement-anchoring` is the rule: publish the distribution, the selection predicate and
  the sample count, and let the pinning test **recompute** rather than hard-code. A bare threshold
  promoted from one project's calibration report is how a stale constant survives a later report that
  quietly replaced it — the skill or doctrine that inherited the number is never updated, because
  nothing links the two documents.
- **Promotable: a METHOD.** A way of reasoning that survives its game. *Declare the discriminator before
  you measure.* *Compare within one frame so exposure and light are controlled.* *Judge a spread against
  the instrument's own error bar, not against itself.* Each is stated without naming a game.
- **Promotable: a REFUSAL.** A schema field or validator that makes a class of error impossible to
  spell.
- **Promotable: a QUESTION.** A capability dimension. The cheapest and most under-used promotion in this
  method, because an unasked question cannot even produce an `unknown` (§4).

### 2.3 The route, and why it is not automatic

**Nominate, never write.** Promotion is a human decision routed through the harness-dev repo:

```bash
node .playdreams/scripts/harness-insights.mjs footage-method \
  "<the method, stated without naming this game>" \
  "<where it should land, and the tier>" [info|minor|major]
```

`footage-method` is a **nomination queue**: *a human applies the test in §2.1 and edits the doctrine by
hand, or discards the nomination.* Auto-propagation is refused on purpose — a finding pushed to every
project arrives stripped of the context that made it true, and the receiving project cannot tell it
apart from doctrine.

### 2.4 Demotion — the half easy to skip

A promoted method that fails on the next reference **comes back down**, and the failure is the evidence.
Three triggers:

- **It fires falsely on a legitimate case.** Watch for this shape specifically if a plate- or
  span-quality metric (built to ask *"can I extract a clean background plate here?"*) is ever wired as a
  general span-**usability** gate: metrics tuned for background-plate cleanliness will reject exactly
  the spans that contain real action — a celebratory or high-motion moment scores worst on "temporal
  consistency" precisely because it is the moment something is happening. **This is a Tier-2 plate
  threshold wearing a Tier-1 gate's name if it is ever connected that way — do not make that connection
  without a demotion review first.**
- **Its assumption turns out to be narrower than its tier.** Re-run §1's assigning question. Move it
  down; leave a pointer where it was.
- **A newer finding retracts its derivation.** A calibration report replaces its own headline numbers
  and a doctrine file that quoted the old ones is never told. Demoting means deleting the number and
  restoring the question.

**Demotion is not a defect report.** Log it the same way, `footage-method`, so the next processing
session sees the correction beside the nomination.

---

## 3. TIER 1 — the three modes of looking

Every footage claim is made in one of three modes. **Naming the mode before measuring is the single
cheapest control in this document**, because the failures below are all mode confusions: a claim made in
one mode using evidence gathered in another.

| Mode | What it is | Answers | **Cannot** answer | The failure when misused |
|---|---|---|---|---|
| **Single frame** | one image, asserted as a screen (`reference-measurement-anchoring` rule 2) | existence · layout · colour · count-at-an-instant · **render order** (never world depth — §5) · relative **projected** size of two things visible together | anything about **how something behaves over time**; anything **causal** (§6.8); **what a LEVEL contains** — census, depth, capacity, spawn budget (§4.1) | A correct, single-instant reading (an aim angle, a pose) generalised one document later into an unqualified universal ("this weapon never aims") — the frame was right, the generalisation was the defect. Elsewhere, levels were repeatedly recorded shallower than authored, each citing one valid frame. |
| **Contiguous run** | consecutive frames, no gaps | identity across frames · continuity · a trajectory and its reversal · a sweep or highlight passing through · *"did this thing move or was it replaced?"* | recurrence · period · whether what you saw is **typical** | A run inside one steady state proves the steady state, nothing else. |
| **Spread samples** | samples distributed across the behaviour's own cycle | recurrence · period · typicality · a **negative** claim (*"it never does X"*) | fine structure **between** samples | Ten frames, all inside one long pose-hold, sampling an event that actually resolved in a fraction of that hold — every sample landed inside the hold and the transition fell between every pair. |

**The three modes classify SAMPLING, not INFERENCE — and that is their hard limit.** They tell you which
frames can support a claim about *time*. They say nothing about whether the frames can support a claim
about *cause*, and no amount of correct mode selection reaches one. §6.8 is that failure, and it is not
reducible to a sampling error.

**Single frame is stronger than it looks and is systematically under-used.** Three things that need
exactly one frame:

- **Render order** — A occludes B, therefore A is composited nearer. One frame. **Render order, not
  world depth** — see §5.
- **Relative projected size of two same-class objects visible together** — two instances of the same
  object family, at different apparent depths in the same frame, give a size ratio that separates near
  from far (keys off `cameraProjection: perspective`; inert under an orthographic camera).
- **A bimodal per-material luminance histogram over a fixed lattice** — cells of the same class at two
  distinct luminance bands *is* a depth measurement, corroborating only (§5), and it needs exactly one
  frame.

**Contiguous run is what settles identity.** An object whose colour or material read as belonging to a
different depth layer, tracked frame by frame across a run, can be shown to have a continuous downward
trajectory — meaning it fell from a front layer rather than being revealed from a rear one. See §5's
discriminator rule: the test has to be written down *before* the tracking runs, or it isn't a test.

---

## 4. TIER 1 — ask the question, or you cannot miss the answer

This is the base case beneath every other failure in this document.

> A checklist that is silent on a question can't even produce an `unknown` for it — `unknown` requires
> the dimension to exist and be left blank. A dimension never in the table generates no `unknown` at
> all; it is invisible to the mechanism supposed to catch exactly this.

The mechanism is `capability-matrix.mjs`'s `DIMENSIONS` — the intake checklist that forces every
dimension to be marked `observed | researched | user-specified | defaulted | unsupported | unknown`. A
dimension that is not in the table cannot be marked anything. **Check the live `DIMENSIONS` list in the
script rather than trusting a count stated in prose here** — the count changes as dimensions are added,
and a number quoted in doctrine is exactly the kind of promoted constant §2.2 warns against.

**The rule.** Before a single measurement, run the dimension table and **write the sentence a
`defaulted` answer commits you to**. Then the failure that follows becomes auditable. A live example of
the failure this prevents: a build's physical dimension got locked to zero on the reasoning that a fixed
camera "shows a flat wall." A fixed camera cannot observe depth directly — but **an unobservable
quantity is not zero**, and the correct finding ("depth is unobservable from this camera") had already
been reached independently more than once elsewhere in the same project's own analysis. The lock did not
cite it. It cited a casual visual impression instead. *That is worse than an explicit bad inference:
there is no inference to audit, no premise to have caught.*

**Two refusals follow, and they are Tier 1:**

- **A decision that locks or defaults an unobservable quantity must cite the unobservability finding by
  id** — a record, not a fresh impression.
- **Before any planarity / absence / "there is no X" lock, state the observation that would falsify
  it.** For depth specifically the falsifiers are cheap and usually already available in existing
  frames: out-of-plane rotation, apparent-size change, occlusion in both directions, photometric
  bimodality — the last two corroborating only (§5).

**The depth question is TIER 1; only its ANSWER is per-dimension — and the answer keys off
`depthEncoding` (§1.1), never off a `2d|3d` label:**

| `depthEncoding` | the question to ask | decisive cues | corroborating only | the failure if unasked |
|---|---|---|---|---|
| **world z** (3D volume) | how deep is the play volume; what is behind the front face | rotation-as-reveal · calibrated perspective change | render order · photometry · apparent size | pieces locked to a plane; a front-face count reported as an exact total when it is a lower bound |
| **layer index** (stacked 2D) | how many layers; what does removing a piece expose — **and is it exposed or replaced** (§5) | reveal-by-removal *with* an `identityBasis` | render order · layer tinting | a flat board built for a layered game; crops contaminated by the layer above |
| **sprite scale** (pseudo-3D) | what is the depth *coordinate*, and what is its scale-to-distance law | projected size **is** the coordinate — read it, don't infer from it | — | discrete layers modelled for a continuous axis: wrong closing speeds and collision timing |
| **sort key only** | is there a depth axis at all, or only an ordering? | a collision or gameplay consequence that ordering alone cannot produce | render order (**circular here — it IS the sort key**) | a 3D rebuild of a compositing trick (§5's bridge-mask case) |
| **none** | prove it — an unobservable is not a zero (above) | the capacity check: could the field have held depth and does not? | — | the inverse failure: flattening a game that has depth |

### 4.1 A level is a TEMPORAL object, not a spatial snapshot

§4 asks whether a dimension is *in the table*. This asks **when you are allowed to read it**, and this
method had the answer backwards for half the properties a level has.

> In almost any genre you cannot rely on a single frame as a point of reference for a level's full
> content. Chain reactions expose elements never on screen at the start. Scrolling screens reveal new
> enemies and obstacles as the camera advances. A destructible 3D stack occludes its rear ranks by
> design, and only after some of the front content is cleared do the layers behind it become visible.

**Genre-independent and dimension-independent — this is not a 3D-stack observation wearing a general
name.** Match-3 and puzzle boards refill and cascade; chain reactions expose pieces that were never on
screen at t=0; layered boards expose their lower layers only as tiles are taken (§5); scrolling action
levels reveal enemies and obstacles only as the camera advances; wave and spawner games emit most of
their content after the start; destructible 3D stacks occlude rear ranks by design.

**What this costs when ignored.** Levels in a destructible or occlusion-heavy game can be repeatedly
recorded as far shallower than authored — each citing a single valid, correctly-gated start-anchored
frame. Nothing in such a record is malformed: it cites a frame, it carries a validity gate, and the
count is *correct for what the frame showed*. **A single-frame extraction of a hidden-content property
does not yield a PARTIAL answer; it yields a CONFIDENT WRONG one**, because the frame looks complete and
nothing in it signals what it is hiding. That is why the refusal (below) is total rather than a
confidence cap: **a one-frame depth claim is not weak evidence, it is not evidence.**

**And an unconditional anchoring rule does not merely fail to catch this — it can DIRECT it.** A rule
requiring every structure claim to cite a start-anchored frame is correct for a count or a budget. For
hidden content it is exactly backwards, because **the start frame is the one frame the game guarantees
hides the rear ranks.** Such a rule marches the measurement to the worst available frame, and the wrong
answer comes out wearing the method's own compliance badge. This is the same shape as §4's plane-lock
finding one turn further round: not *"the unobservable was treated as absent"* but *"the instrument was
aimed at the moment of maximum unobservability, by rule."*

**So anchoring splits by PROPERTY, never by one category called "structure."** Which end a claim anchors
to is a property of the **question**, not of the kind — this is exactly `reference-measurement-anchoring`
rule 2, restated here for the reasoning behind it:

| Property | Anchor | Why | The failure if anchored the other way |
|---|---|---|---|
| initial count · resource budget (balls, moves, lives, ammo) | **EARLY** — start-anchored, progress readout cited as zero | what the level GRANTS is settled at t=0 | a count from mid-run measures what REMAINED, not what was authored |
| content census · depth · capacity · termination rules · spawn budgets · reveal order | **LATE** — during and after play, over a registered window | what the level HIDES or INTRODUCES is not present at t=0 to be seen | confidently-wrong shallow levels; a refilling board's real piece population read off its opening deal; a wave game's budget read off wave 1 |

**Normally the LATE anchor lands post-reveal. It does not have to.** An early frame is legitimate when
the reveal channel is available at t=0, independent of any future reveal — a rotating platform exposed
by its own rotation, a container that was never occluded to begin with. What a landed check would
refuse is the `startAnchored` **flag** and evidence that resolves to a single frame, never an early
frame index as such — **follow this by judgement today; this harness's `reference-measurements.mjs`
does not yet check it (§7 has the current state).**

**The reveal argument — the thing a LATE-anchored record now owes.** *"I looked at a good frame"* is not
an enumeration. What makes one is an argument for why the enumeration is now **CLOSED**:

1. **which frames exposed which content, through which channel** (the channel list is in §5, and the
   channels are not equal — destruction- and rotation-reveal are geometric and decisive, while occlusion
   order, apparent size and shadow separation are corroborating only);
2. **what would have shown more** — the reveal that never fired, the shot that was not filmed, the side
   that never faced the camera. An enumeration closes on an argument about what it could still be
   missing, not on the absence of one.

Closure has exactly three honest bases and one honest refusal: `terminal-state` (the level was played to
its end and the content is accounted for — the only basis that supports an *exact* value),
`exhausted-reveals`, `lattice-complete`, and `open`. **The last two are LOWER BOUNDS by construction**
and must be declared as such — write a bounded value as a range (`{minimum, maximum: unknown}`), never
as a bare number with the bound noted only in a comment.

**A completeness ratio must name the POPULATION it is complete with respect to.** *"N of N cells
accounted for"* is exactly what makes a flat, wrong verdict look rigorous when the denominator is **the
method's own visible front face** — that ratio is 100% of what the method can see whether the true
structure is one rank deep or six. *"N of N **visible front-face** cells"* is honest; *"N of N cells"*
is not. Fuller treatment: `reference-measurement-anchoring` rule 12.

**Where this stands in this harness today.** `reference-spans.mjs` (the named span registry a LATE claim
cites its window against) is landed and enforced. The fuller temporal-enumeration check —
`temporalProperty` + `enumeration{spanRef, revealEvents[], closure{basis,note}, population}` +
`bound`, refusing a LATE property that carries the `startAnchored` flag or resolves to one frame — is
**not yet built into this harness's `reference-measurements.mjs`**. Follow the rule above by judgement
until it lands; do not assume it is currently machine-checked.

---

## 5. TIER 1 — the timescale rule, and the techniques that worked

### 5.1 "Far enough apart" is a timescale, never a sample count

**A sample count alone can satisfy "use several frames" while still being `n = 1` in every way that
matters.** Ten frames that all sit inside one pose hold are ten looks at one state, not ten independent
observations. What a landed check would refuse them on is the sample **window** measured against the
**timescale of the behaviour** — two numbers, declared (the check itself is described just below, and
it is not yet built into this harness — apply the rule by judgement in the meantime):

- **`eventTimescaleMs`** — the shortest state the claim must **distinguish**. *"This weapon never
  re-aims"* must resolve a re-aim that can happen within a single frame interval, and a low-fps
  extraction cannot, so that claim would be refused **on the fps alone**. *"This weapon holds distinct
  aim positions"* only has to tell one hold from another, a much coarser bar. Same footage, different
  claim, different bar.
- **`cycleTimescaleMs`** — the period over which the behaviour repeats. **The window must cover two of
  them.** A shorter window can sit entirely inside one steady state, and then *"we saw no change"* and
  *"we sampled one state"* are the same observation.

This is enforced by a behavioural-sampling check in the fuller measurement-record validator — refusing
span vs. interval × (n−1) arithmetic that doesn't reconcile; a declared span that disagrees with the
span recomputed from the cited frames and fps; the **largest gap** between consecutive frames exceeding
`eventTimescaleMs` on a `continuous` sample (a flattering mean interval can hide burst-then-silence); a
sampling interval slower than the event; and a source fps too coarse for the event regardless of
sampling. **This check is not yet part of this harness's `reference-measurements.mjs`** — apply the rule
by judgement until it lands.

**Its central defeat, stated so nobody trusts it further than it earns:** both timescales are typically
author-declared with no independent lower bound, so the check is only as honest as the numbers fed to
it. Declaring both timescales artificially close together can make even the pathological ten-frames-in-
one-hold record above pass, because the ratio of a real long hold to a small declared cycle can read as
"several cycles covered." Nothing is malformed in such a record; the coverage rule simply has a
denominator the author supplies. The honest fix is a numeric **source**, not a tighter number: each
timescale should cite a distinct, independently-measured record it was computed from, with a record
refused for citing **itself** as its own source.

### 5.1a The cycle rule presumes the behaviour HAS a cycle

`cycleTimescaleMs` and "cover two of them" are a **periodic** model. A great many game behaviours are
not periodic — they are **opportunity-triggered**, and the trigger is a state reached through play.

> A match-3 board auto-reshuffles **only when the board has no legal move**. Forty minutes of footage;
> the captured player never reaches a dead board. Ordinary cascades run every second or so, so the agent
> honestly declares roughly that as the behaviour's cycle, samples ten seconds, sees no reshuffle, and
> writes `[observed] no automatic reshuffle`. Every arithmetic check passes. The clone then spends real
> engineering guaranteeing every generated board has a move — solving a problem the reference may not
> even have, or missing one it does.

Nothing was deflated. The author picked an honest number **from the wrong kind of clock**, and the
validator converted an inapplicable model into apparently sufficient coverage. So:

- **Declare `temporalModel` before either timescale**: `periodic` · `opportunity-triggered` ·
  `stochastic` · `one-shot` · `unknown`. **`cycleTimescaleMs` is meaningful only for `periodic`.**
- **For an opportunity-triggered claim the denominator is a COUNT OF OPPORTUNITIES, never elapsed
  time.** *"Never auto-reshuffles"* needs a count of dead-board opportunities observed. **Refuse a
  "never X" whose qualifying-opportunity count is zero** — that observation has no denominator and is
  not a negative finding, it is an absence of the experiment.
- **For `stochastic`, an event rate must come from somewhere other than this window**; without one the
  only honest verdict is `undetermined`.

This is the shape of every expensive negative footage-derived builds tend to produce: *"there is no
aiming"* when the weapon actually re-aims **between shots** — an opportunity-triggered event whose
opportunity is a shot, not elapsed time; *"this material isn't heavy"* from two impacts assumed
comparable with no recorded contact geometry — two opportunities, non-comparable. **Counting the
opportunities you actually observed is the control both of these lack.**

### 5.2 The technique catalogue

Each entry states its tier and the caveat that bounds it.

**Jump or throw arcs: apex first, then rise and fall separately — TIER 1.** One parabola fitted to a
whole arc biases the apex and gravity when rise and fall differ (variable-height jump, fast-fall
gravity), and R² of 0.99 gave no warning. Find the apex model-free (the extremum of the tracked
positions), fit rise and fall each on their own, and report the two gravities. Never accept a
one-gravity fit on its R².

**Declare the discriminator before you measure — TIER 1.** Write the sentence that decides between the
rival readings, *then* take the measurement. *"A revealed element appears the instant the front one
leaves and never moves; a fallen one has a trajectory"* — stated before tracking runs, which is what
makes it a test rather than an interpretation after the fact. Its stronger form is **name the rivals and
design the measurement that separates them**: list every competing explanation for an observed effect
(distance, speed, a scripted animation curve) and check each independently rather than accepting the
first plausible one.

**Paired comparison inside one frame — TIER 1, and narrower than it sounds.** Compare two things in the
same image so the **global capture state** — exposure, white balance, encoder, camera, tonemap — is
controlled by construction. This is the productised form of a shading protocol: two named surfaces on
**the same object**, in the same frame (one face against another, same lighting, same frame).

**What one frame does NOT control is anything that varies across the frame**: vertex colour, baked
lighting, albedo differences between two objects with the same material name, ambient occlusion,
vignette, local exposure, fog, decals, post FX. A concrete failure shape: two rows of the same character
model, one row consistently brighter than the other in every capture, that reads exactly like a
directional-light-plus-depth cue and is in fact baked vertex colour plus a screen-space vignette.
Rebuilding it as depth-plus-directional-light gives a rig that breaks the moment an instance changes
row.

**So the same-frame pair must be the SAME SUBJECT in two states, not two subjects in one state.** The
correct pattern: one fixed patch of ground, measured once in an occluder's cast shadow and again once
the occluder is gone. Identity is held; only the condition changes. Two *different* objects compared in
one frame yields luminance classes, never a lighting or geometry conclusion.

**Judge a spread against the instrument's own error bar — TIER 1.** Two apparently similar spreads can
be entirely different findings depending on how precise the measuring instrument was:

| case | instrument | error | verdict |
|---|---|---|---|
| A | a sharp-edge-derived measurement | tight (a few px) | many distinct values → **REAL**, an authored variation |
| B | a soft-mask-median measurement | loose (many px) | many distinct values → **NOISE**, inside the instrument's error |

Nothing about the raw spread alone distinguishes them. Only knowing how precise each measurement was
does. Building per-instance conclusions out of the loose instrument's numbers is fitting the instrument,
not the game.

**Prove the absence was a CHOICE, not a constraint — TIER 1.** Having measured that one region only
carries one visible layer, check whether a nearby structure demonstrates the *space* for more layers
existed and simply wasn't used. That converts *"we saw one layer"* into *"one layer is authored"*, and
it is the cheapest strengthening available on any negative finding.

**Reveal-by-removal — TIER 1 principle, TIER 2 mechanism.** Removing a piece exposes what was behind it.
In 3D: an N-cell lattice census run to completion, every visible front-face cell resolved, over enough
settled samples to trust it. In 2D this is *direct*: a layered board exposes its lower layers as tiles
are taken (`reference-verification` already treats this as first-class).

**Two caveats.**

- *The instrument's ceiling.* A lattice census **cannot report more than its own cell count** — that is
  how a lower bound becomes an exact value without anyone deciding to promote it. Use reveal for
  **existence**; use destruction **events**, never occupancy, for magnitude.
- *Reveal is not distinguishable from REPLACEMENT.* The discriminator above — *"a revealed element
  appears the instant the front one leaves and never moves; a fallen one has a trajectory"* — separates
  *revealed* from *fallen*. It does **not** separate *revealed* from *spawned in place*. A replenishing
  slot grid that instantiates a new element into the vacated cell on the next frame, with the spawn
  animation suppressed, satisfies it exactly, and a rebuild that authors static layered content for a
  game that generates replacements on demand gets layout, solvability and save data wrong.
  **A reveal establishes only that an occupant became visible after a removal.** Persistent-identity
  needs **pre-removal information tied to the later occupant**: a visible edge or sliver, a shadow,
  partial occlusion, another view, or a deterministic repeated replay — recorded as an `identityBasis`.

**Read the enumeration BACKWARD, and track each candidate FORWARD — TIER 1, and it is the working
direction §4.1 implies.** The start frame is the emptiest evidence a level offers about its own
contents; the **latest** frames are the richest, because everything the level was hiding has by then
been forced into view by play. So enumerate from the END of the window and work back, rather than
counting the opening frame and hoping the count survives.

Then **track each candidate rear element back in time**, which is the discriminator that separates the
two readings a late frame cannot distinguish on its own: *a genuine rear element has NO trajectory
before the front opened up; a front element that toppled rearward does.* It inherits the caveat above
unchanged: it separates *revealed* from *fallen*, and does **not** separate *revealed* from *spawned in
place* without an `identityBasis`.

**The channels that can actually see occluded content on a fixed camera**, ranked by weight, and their
weaknesses, are the reveal-channel table in `reference-measurement-anchoring` rule 11 — repeated here
only as a pointer, so the ranking lives in one place: destruction- and rotation-reveal are geometric and
decisive; occlusion-order change, apparent-size and shadow-separation are corroborating only, because
each is reproducible by a compositing trick or an authored curve with no depth axis at all.

**Occlusion ordering establishes RENDER ORDER, never world depth — TIER 1, corroborating only.** A
occludes B ⇒ A is composited nearer. One frame. A screen-y sort reproduces one-directional occlusion, and
*"check both directions on the same object"* is the answer that closes it for render order alone — an
object drawn on top of a scenery piece in one frame, and occluded from below by the same scenery in
another, shows the compositor sorts this pair both ways. **That answer is insufficient for world depth**:
a 2.5D platformer with region-switched foreground masks (a character composited above a railing in the
upper half of a screen, clipped by a foreground mask in the lower half) reproduces the identical
bidirectional pattern with **no depth axis at all**. Bidirectionality proves the compositor can assign
one object different orders. It does not prove metric depth, continuous depth, or even a consistent
ordering relation.

**So an occlusion-only probe may conclude `renderOrder` and nothing else.** A `worldDepth` claim must
cite an **independent cue family** — calibrated perspective change, camera or object motion producing
parallax, out-of-plane geometry, or a collision consequence. *"Independent" is judgement, not a count of
cue names:* several cues can all be driven by one screen-space script.

**Apparent size as a depth ruler — TIER 2, keyed on `cameraProjection: perspective`.** A same-class
object's projected size falls with distance.

- **The confound most easily refuted: speed.** Correlate width against elapsed time and against speed
  separately, pooled over several instances; a shrink that survives inside every narrow speed band is
  not a speed artefact.
- **The confound easiest to miss: age.** An authored lifetime scale curve — an object scaled down over a
  fixed duration for a "receding" look — is *perfectly correlated with time and uncorrelated with
  speed*, which is precisely the same signature a genuine distance-based shrink produces. Also
  unrefuted by a speed check alone: per-instance scale, FOV zoom, LOD swap, squash-and-stretch, billboard
  animation phase.
- **Therefore:** apparent size alone establishes `projectedScaleChanges`. A `depthChange` claim needs a
  declared `cameraProjection` **and** a cue independent of the object's age and animation state.
- **A hard-won corollary:** an object descending several of its own diameters toward the camera along
  screen-y does not thereby change apparent size if the camera is not actually approaching it.
  **Screen-y is not depth** — a renderer faking depth by scaling with screen-y would grow that object,
  and a genuine one moving parallel to the view plane will not. Descending on screen ≠ approaching in
  depth.
- Under `cameraProjection: orthographic` the ruler is **inert**, not merely weak — projected size is
  constant with distance, so a shrink there is *always* authored. Under a `depthEncoding: sprite scale`
  game (pseudo-3D racer) the ruler is not a cue at all: it **is** the depth coordinate.

**Rotation-as-reveal — TIER 2 (`worldStateDimensions` ≥ 3), and the strongest cue in the catalogue.** A
rigid body that tumbles is its own turntable; every destruction event in a physics-heavy game is a free
multi-view capture of the piece that was destroyed. Its strongest use is a rotating **platform or
structure**: it turns past a static camera, so its own sides show themselves with nothing needing to be
destroyed — geometry can be **directly observed rather than inferred**, where a fixed-camera level might
need many settled samples to establish the same fact indirectly. *"The camera is static, the objects are
not."* **Caveat:** only recovers geometry for things that actually move, and a single-phase reading is
phase-dependent (a tower read mid-rotation, or after it's been half-destroyed, understates its true
extent). **Why it is the strongest:** out-of-plane rotation cannot be produced by a compositing order or
a sprite-scale curve, so it survives the two confounds that reduce every other depth cue here to
corroboration. Look for a rotating or tumbling body **before** reaching for occlusion or size.

**Photometric bimodality over a fixed lattice — TIER 2 (lit scenes), corroborating only.** Depth reads
out as luminance when the light is fixed. One frame. **Subject to the same-frame limit above:** a
luminance class is a luminance class. Geometry, baked lighting, albedo, AO and post-processing all
produce it, and no pixel-only test separates them. It corroborates a depth finding that has an
independent geometric cue; it does not make one.

**Source-region isolation (crop where the element stands alone) — TIER 2 (`assetRepresentation:
sprite`).** Full treatment: `reference-art-production`. Crop an element from wherever the footage shows
it isolated — gap-separated, unoccluded, against a flat ground — never from where it abuts or stacks
against neighbours. **Does not survive to a mesh** — there is no isolated crop of a mesh; the mesh-family
replacement is an angular-coverage census, and it is `[UNVALIDATED]` here until a project actually runs
one. And an isolated region is not automatically the RIGHT region: isolation is a property of the crop,
not of the asset family — a beautifully isolated portrait crop can be a separately-retouched
illustration with a different silhouette from the in-game sprite.

**Self-calibrate size from a local modal measurement over a temporal window — TIER 2, and often
mislabelled.** Per-level or per-region rescaling is not perspective foreshortening, and a temporal mode
is meaningless under a moving camera. This is the entry most likely to be misapplied as if it were a
general depth cue. Do not carry it up without re-deriving it for the new project.

**Motion parallax from an object's own translation — TIER 2 (3D), `[UNVALIDATED]`, and deliberately
last.** An object sweeping laterally past a static camera produces genuine parallax without a camera
move, but it is the most expensive instrument on this list relative to what it buys — several cheaper
cues usually answer the same question first. *"The lesson is not 'we lacked parallax,' it is 'we did not
need it.'"* Reach for the expensive instrument last.

**Audio as an event clock — GENRE-shaped, and a worked demotion.** Tested on at least one corpus and
found useless as an event clock there. `reference-game-intake` correctly refuses to let the next project
inherit that negative: re-run the test on the new corpus rather than assuming it will fail again. That is
a Tier-3 result kept out of Tier 1 on purpose, and it is the model for how a *negative* finding should
travel.

---

## 6. TIER 1 — the failure taxonomy

**Most expensive failures are one shape: a number measured on one thing, applied to another** — §§6.1–
6.6, six mechanically distinct sub-shapes. **Two more are not that shape at all** (§§6.7–6.8), and both
are cases where every individual measurement is correct and the conclusion is false anyway. **Two more
are structural rather than measurement failures at all** (§§6.9–6.10): one lives at the boundary where a
record becomes a sentence, and one is a ratio that cannot come out wrong. Recognise the shape and the
remedy follows.

### 6.1 Pose / sample mismatch — right property, unrepresentative subject

- **A shading rig solved against the wrong pose.** A face-to-face luminance ratio measured on a
  **tumbling** piece is not the same ratio a **resting** piece shows, because a tumbling piece's
  camera-side face is not a resting piece's front face — it is a face turned away from the light. A rig
  solved against the tumbling measurement can darken exactly the faces the player actually looks at.
  Both readings are individually correct; the schema recorded what was measured, not the pose it
  generalises to.
- **A run of frames that all shared one pose by construction.** Ten frames taken near a repeated event
  can all land inside the same brief window of that event and still look like an independent sample of
  ten.
- **Universal negatives from tiny non-random samples.** *"This material is not heavy"*, asserted from
  two impacts assumed comparable with no recorded contact geometry, overturned on closer inspection. The
  shape repeats: a small sample plus a plausible causal story.

### 6.2 Reference-frame mismatch — the number is in the wrong space

- **Screen-space speed read as world speed**, producing a physical constant that does not actually
  exist.
- **Source pixels vs. capture pixels, never reconciled.** A declared capture resolution that is recorded
  and then never read again lets a tolerance comparison silently assume capture space equals the
  measurement's declared source space — at any non-trivial downscale ratio, a handful of source pixels
  can be a fraction of that many capture pixels, and a tolerance check comparing the wrong space passes
  or fails for the wrong reason.
- **Axis blindness.** A census that measures only lateral (screen x/y) displacement misses a family
  whose dominant motion is *into depth* — undercounting exactly the elements moving that way.

### 6.3 Scale mismatch — a ratio whose two halves come from different places

The general shape: a ratio whose numerator and denominator were measured against different anchors, or a
value that should have been a *consequence* of another measurement but was instead authored as an
independent *input*. A world-scale constant calibrated against one level's reference object, then
divided into a measurement taken on a *different* level whose own reference object is a different size,
manufactures an error out of nothing — confirmed by re-deriving the same ratio through a second route
that shares no intermediate value with the first.

**The remedy is not care, it is construction:** derive one side from the other. Watch especially for
**circular calibration** — a physical constant solved from an observed timing, while the timing
threshold used to define "observed" was itself chosen to make that constant come out sensible. The pair
is then self-consistent and anchored to nothing. Anchor to the footage once; derive everything
downstream; then re-measuring the anchor re-solves the whole chain instead of breaking it.

### 6.4 Sampling mismatch

§5.1's timescale rule, and §5.1a's opportunity-triggered correction. The two are different failures:
§5.1 is *too few samples for the claim*; §5.1a is *the right number of samples against the wrong kind of
clock*, and the second needs no bad faith and passes every arithmetic check.

### 6.5 Hedge laundering — a bound loses its qualifier crossing a document boundary

A number correctly recorded as a lower bound — *"N. FRONT-FACE COUNT ONLY, a LOWER BOUND"* — becomes an
exact rate one document later (*"N pieces per event, therefore X per shot"*), and that rate then carries
forward into a design document as fact, wrong by a large factor. The same pattern recurs for a spatial
bound (a `>=` quietly becomes "clamped to the observed value") and for a scale factor (*"a lower bound by
an unknown factor"* used two sentences later as an exact ratio to refute an unrelated claim, and the
refutation was wrong).

**The hedge lives in free-text notes, which nothing downstream parses.** It survives exactly as long as
whoever writes the next sentence remembers to keep it. The fix that closes this for one case: a
`bound: exact | lower | upper` field, required whenever the record's own notes carry bound language,
with any downstream arithmetic on a non-`exact` record refused. Elsewhere the hedge still lives in free
text.

### 6.6 Category mismatch — the coarse-grain version of the same shape

- A threshold tuned to answer one question (*"can I extract a clean plate here?"*) applied as a gate on
  a different one (*"may this content be used at all?"*) can silently reject the majority of legitimate
  material — see §2.4's demotion trigger.
- A genre or template match scored on shallow keyword overlap can report a "strong match" between two
  genuinely dissimilar games that happen to share two generic tags.
- A comparison gate whose "found" logic is bidirectional-substring matching, with no consumed-match
  bookkeeping, can report every check passed on a fixture deliberately built to fail every one of them —
  because one loosely-named record can satisfy two different expected matches at once. **The stake this
  violates, stated as sharply as possible: "nothing was checked" must never look like "everything
  passed."**

### 6.7 Referent identity — the corpus does not describe ONE system

Every rule above assumes the clips are views of the same game, same build. **Nothing enforces that by
default.** Concrete failure shape: footage assembled from different versions of a live-service game —
one clip from an early build with one balance value, another clip from a later build where that value
scales differently, a third from an intermediate build with a mechanic since removed. Same HUD, same
map art, same resolution, same nominal frame rate. Every individual measurement, taken per the rules
above, is valid. The rebuild ships a combination of mechanics **no single released build ever had**,
because the falsehood exists only in the *conjunction* and no per-record validator can see it.

Generalise the fix from what already exists for cross-clip shading comparisons (which already refuse
motion evidence sourced from a different clip):

- Every clip declares `buildIdentity` · `recordingSession` · `platform` · `compatibilityGroup` ·
  `identityBasis` (**how** identity was established, not merely that it was asserted).
- **Refuse any game-level claim whose evidence crosses compatibility groups** unless it declares
  `crossVersionInvariant` and says why the property is one.
- **Ceiling:** code enforces declared compatibility. Nothing can tell two visually identical clips from
  different builds apart without external provenance — `identityBasis: "looks the same"` is a legitimate
  value and must cap confidence.

### 6.8 Causal confound — footage is OBSERVATIONAL, and no mode of looking fixes that

The three modes of §3 govern *sampling*. A mechanic is often a **causal** claim, and a video offers **no
interventions** — you cannot hold a variable fixed and vary another. Concrete failure shape: in a
deck-builder, enemies appear to gain a stat boost whenever a resource pool falls below a threshold — when
in fact **both are caused by a third variable**, a run-progress stage that independently boosts enemies
and thins the resource pool. Temporal precedence, recurrence, a declared discriminator and controlled
capture conditions can all be satisfied while missing this, because the missing rival is a latent
variable, and "declare the discriminator before measuring" only ever enumerates the rivals you thought
of.

- **Classify every claim `descriptive` | `predictive` | `causal`.** A footage-derived mechanic is
  `predictive` by default — *"these co-occur"* — and that is usually enough to build.
- **Refuse `causal` unless the record cites** an intervention that varies the proposed cause with named
  confounders held fixed, or a **natural experiment** (the same proposed cause occurring at different
  values of the suspected confounder), or declares `causalStatus: undetermined`.
- **Ceiling:** code can require the intervention and control fields. It cannot decide whether the
  confounders that matter were named. Judgement, permanently.
- **Cheap and under-used:** the natural experiment is usually *already in the footage* — find the case
  where the two variables come apart, and look there first.

### 6.9 The citation boundary — where most of the others actually happen

The most important structural conclusion in this taxonomy: a correct measurement becomes false only when
its value turns into an unqualified universal claim in a document one layer up — a universal claim that
**no measurement record itself ever actually states**.

- The guard must cover **positive** records too. A correct, positive, single-instant reading can seed a
  false universal exactly as efficiently as an unguarded negative would.
- Prose detection cannot do it reliably. A negative-cue text scan over a real ledger of measurement
  records has been shown to catch only a couple of hits, missing the one record that actually mattered.
  Polarity has to be a declared **field on the citing sentence**, not inferred from the sentence.

### 6.10 The self-referential denominator — a completeness ratio whose population is the instrument's own reach

A completeness claim like *"N of N cells accounted for, zero unresolved"* whose denominator is **what the
method could see** returns N/N whether the true structure is one rank deep or six — the ratio is 1.0 by
construction and carries no information about the quantity it appears to certify.

This is not §6.5 (a hedge present and then lost) and not §6.6 (a mis-categorisation): every number can be
correct, the qualifier can even be written down, and the ratio is still vacuous. **The tell is that no
possible state of the world makes the ratio anything but 1.**

- **Ask of every completeness ratio: what value could this have taken?** If the answer is *"only
  100%"*, it is an instrument self-report, not a census.
- **Name the population in the ratio itself**, so the qualifier cannot be dropped at a document boundary.
  *"N of N **visible front-face** cells"*, not *"N of N cells."*
- **The general form:** a metric whose denominator is *the set the method examined* measures diligence,
  never coverage. Full treatment and the enforced check: `reference-measurement-anchoring` rule 12.

### 6.11 Provenance shapes from a footage-derived build — field-proven

Universal (reference lane). Each was a real, confident error on a shipped reference build.

- **A particle field is not a rectangle.** An emitter has an origin, a growth curve, a peak extent and a
  decay; no single frame defines its extent (*example:* a box read mid-expansion understated the bloom
  ~3.7× in width). If the schema forces a box, measure at the **plateau midpoint**, record the
  plateau's own stability, and capture the build **by the same rule** — the plateau, never "N seconds
  after the trigger". A tolerance tighter than the reference's own stability (*example:* stable to
  ~30 px, judged at 6 px) passes on a lucky frame: use a per-element tolerance, compare origin + peak,
  or exempt the emitter honestly.
- **Validate the instrument on a known answer first.** Measure something whose true value you know
  independently (*example:* blocks at a known seam pitch exposed a mask run-length "width" as ±35%
  systematic error, which more samples did not fix). A spacing averages per-edge error down; a single
  width does not.
- **A consistent corpus can still be a biased sample.** Before generalising a property to "the game",
  ask what *kind* of thing every measurement was taken on (*example:* every measured level was the flat
  kind; one rotating level was at least three deep — depth was a property of the level type).
- **Secondhand corpora stay `[researched]`.** Walkthroughs and wikis can supply authoring vocabulary,
  never facts about the levels you filmed, and are never promoted to `[observed]`. A vocabulary match
  between their objects and yours is plausibility, not identity — flag it, don't resolve it.
- **Correct the record, not just the code.** A refuted claim has usually spread (*example:* one
  frame's "warm flash" had reached the GDD three times, the art direction, a notes file and four
  scripts). Retract it in every artifact; keep the original text marked superseded rather than
  rewording it silently.

---

## 7. What is enforced in this harness today — and each gate's ceiling

Read the ceiling with the gate. A check trusted past its ceiling is worse than no check. **This table
describes THIS harness's current state, not a target state** — several rows below are the required
practice this document teaches, marked plainly where the code to check them automatically has not
landed yet.

| Enforced today | Refuses | Its stated ceiling |
|---|---|---|
| **Four-part citation** `(clip, frame, extraction, fps)` — `citationProblems()` in `reference-measurements.mjs` | any missing part | presence, not validity; a numeric-looking `fps` string silently disables the downstream arithmetic |
| **Layout constants** — recorded in `recordProblems()` | a layout entry with no aspect or resolution | presence, not that the aspect is right |
| **Structure anchoring** — recorded in `recordProblems()` | not `startAnchored` and not `remainderOnly` | **this is the OLD, unconditional half of the rule** — correct for count and budget, wrong for hidden content (§4.1). The EARLY/LATE split is the current doctrine (`reference-measurement-anchoring` rule 2); the code has not been split to match yet |
| **Region-subject binding** — `regionSubjectProblems()` | a measured region that names nothing in common with the claim it supports | a weak lexical test by design — the strong version needs the footage itself |
| **Span registry** — `reference-spans.mjs` | a reserved `span-<n>` id · an unnamed clip or extraction · a quoted `fps` · a one-frame "span" · bounds that do not resolve · two names for one window · a duplicate id · a citing record whose window falls outside, or whose clip/fps disagree with, the span it names | it checks that a cited window IS the window the id names. It cannot check that it is the RIGHT span for the claim — two equally well-formed spans over the same clip can both resolve, and only one is the one the claim needs |
| **Extraction identity** — `footage-sweep.mjs` | a bare `f_####` with no clip or extraction attribution | only for frames it produced; a project that still has pre-extraction frames on disk can carry unattributed files alongside attributed ones |
| **GDD provenance** — `gdd-provenance.mjs` | an `[observed]` claim citing no validating record | tagging, not truth — a confidently-cited wrong claim passes every rule here. Scans bullet lines only |

**Described here as required practice, NOT yet code-enforced in this harness — apply by judgement:**

| Not yet enforced | What it will refuse once landed |
|---|---|
| **Behavioural sampling** (§5.1) | span < 2×cycle · interval > event · source fps > event · largest-gap > event on `continuous` · declared span ≠ span recomputed from cited frames · `assumed` timescale at high confidence |
| **Temporal enumeration** (§4.1) | a `structure` claim naming no `temporalProperty` · a LATE property declared `startAnchored` · LATE evidence resolving to one frame · a missing `spanRef`/`revealEvents[]`/`closure`/`population` · an invented reveal channel · `lattice-complete`/`open` closure without `bound:"lower"` |
| **Completeness ratio** (§6.10 / rule 12) | an `N of N` ratio in a record's own text with no declared population |
| **Shading protocol** | a protocol outside a fixed enum · renamed levels · a declared ratio that does not recompute from its own levels · a cross-frame claim with no independent motion evidence |
| **Recall / inventory** (a `reference-provenance.mjs`-shaped check) | an inventoried screen or animation with no supporting record at all |

**Even where a check IS landed, its central honest limit tends to be that both halves of a timescale, or
a threshold, are typically author-declared with no independently-measured lower bound** — so the check
is only as strong as the numbers fed into it. Treat a declared timescale or threshold as a claim that
itself needs a citation, not as ground truth.

---

## 8. What this process still cannot catch

Stated plainly so nobody relies on it.

1. **An undeclared claim.** Every validator above fires only on a **declared** field. Nothing detects an
   author who makes a behavioural claim and simply omits the field that would trigger a check. Declaring
   it is yours.
2. **A confidently-cited wrong number.** *"The failure mode of pixel measurement is not uncertainty, it
   is confident wrongness."* A handful of wrong numbers in one pass are typically each caught only by
   opening the actual frame. The looking is not automatable.
3. **The author-declared timescale hole** (§5.1, §7). Deflate a declared cycle relative to a real hold
   and a check built to refuse aliasing can be made to pass.
4. **Recall, at every level.** No instrument asks *"what else is in this frame that nobody has a
   question about?"* §4's unasked-question failure is the base case; an inventory-bounded recall check
   is the same defect one layer up — an inventory that lists 3 of 9 things a project actually has passes
   cleanly at 3/3.
5. **A wrong claim one document downstream of a right record** (§6.9). Nothing checks the citation
   boundary today, in either direction, for either polarity.
6. **A hedge that dropped its qualifier** (§6.5). A `bound: exact | lower | upper` field is built for one
   case only — a temporal enumeration whose closure basis is `open` or `lattice-complete` — once that
   check lands (§7). Everywhere else the hedge still lives in free-text notes, which nothing downstream
   parses.
7. **A review that reads the write-up rather than the frames.** A review that checks a document's
   internal consistency against its own supporting notes cannot catch an evidence-collection failure,
   because the notes carry the same error the document does. **Hand a reviewer the raw frames and the
   strongest rival hypothesis, not the report.**
8. **The frame corpus's own hygiene, independent of the ledger's citation discipline.** Every enforced
   citation rule sits *above* whatever frames actually exist on disk. A ledger can be perfectly cited
   while the frame files it cites are inconsistently named, partially missing, or resolvable only from a
   location that does not survive the session — see `reference-measurement-anchoring` on extraction
   identity and `reference-corpus.mjs`'s persistence states. The discipline can hold in the ledger and
   not on disk; check both.
9. **A moving camera.** `[UNVALIDATED]` across the board. This method's evidence base is fixed-camera
   footage. Camera-model inference, world-scale recovery, view-coverage census and independent-motion
   segmentation under a moving camera are **untested predictions**, and this document does not claim
   them as proven.
10. **A corpus that is not one game** (§6.7) and **a latent confound** (§6.8). Neither is checked
    anywhere by default today; both are genuinely harder to catch than the shapes above and by this
    document's own frozen-corpus rule (§2.1 condition 3) count as *specified, not landed* until a real
    corpus exercises them.
11. **Temporal aliasing whose true frequency is the unknown.** §5.1's fps floor refuses a claim whose
    `eventTimescaleMs` the footage cannot resolve — but a fast periodic motion sampled near its own
    frequency can read as slow or reversed, and the true frequency is *the thing being discovered*, so
    the floor is being computed from the wrong number. Recorded here as an open, low-confidence concern
    rather than folded away.
12. **An UNDECLARED temporal claim on a kind that is not `structure`.** §4.1's rule reaches a level's
    census, depth and capacity because `structure` is temporal by kind — but a termination rule written
    as a `timing` record, or a spawn budget written as a `count`, is temporal only if its author declares
    `temporalProperty`, and nothing detects an author who does not. The one edge that escapes this is
    the completeness-ratio check, which runs off a record's own text and needs no declaration — it
    catches the *sentence* that launders a bad verdict, not the claim behind it.
13. **A faithful recording of a reference BUG.** The footage shows what the build did, including what it
    did wrong. Nothing in this method separates *authored behaviour* from *defect*, and copying
    faithfully is the method's stated goal — so a reference bug reproduces by design. Only domain
    research (`_reference-lane.md`'s second input channel) can flag it, and that is judgement.

---

## References

`_reference-lane.md` (the route) · `reference-measurement-anchoring` (the citation and anchoring
contract every number must satisfy — rule 2 is the authoritative EARLY/LATE split, rule 11 is the
reveal-channel table, rule 12 is the completeness-ratio rule) · `reference-game-intake` (Step 4 covers
the extraction layer and the span registry this document assumes) · `reference-absence-list` ·
`reference-art-production` · `reference-verification` · `reference-gdd-terminus` ·
`_harness-insights.md` (the `footage-method` nomination queue) · `_growth-measurement.md` (the
promotion-test precedent this file's §2 is modelled on).
