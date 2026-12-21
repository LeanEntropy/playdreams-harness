---
name: reference-game-intake
description: Turn a reference game — name, developer, reference links and one gameplay video — into a decision-ready intake report before a line of game code is written: a genre-derived brief saying WHAT FOOTAGE TO SUPPLY, the store identity, the user-validated footage spans with a per-span camera regime, and a capability matrix where every unknown names the clip that would resolve it. Run from /start-from-reference, or on request ("start from this game", "clone this", "here is a video of the game I want").
globs: [".playdreams/var/reference/**", ".playdreams/var/state/scope-state.json"]
---
<!-- GENERATED from .playdreams/skills/reference-game-intake/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Reference-Game Intake

The **third way to start a game**, beside `/new-game` (from scratch) and
`/install-to-existing-game` + `/setup-game` (an existing project). It answers one question and
refuses to pretend it answered any other: **what can we actually know about this game from a name,
a developer, some links and one video — and what can we not?**

Output: `.playdreams/var/reference/` (`genre-doc.md`, `clip-plan.json`, `store-identity.json`,
`footage-analysis.json`, `capability-matrix.json`) plus the `referenceIntake` stamp on the gate
ledger. Nothing here builds a game. It produces the evidence the normal pipeline then designs against.

**It is not passive.** The first calibrated run built "a working slice of the mechanic, not of the
game" — tray capacity, full-tray behaviour, the termination rules, the level layout and the combo
window were all *invented*, because the one supplied video never showed them. That was a **coverage**
failure, not a method failure. So this skill says up front what to film (Step 2), and afterwards says
what is still unknown **and what would resolve it** (Step 6).

## What this is NOT

Stated up front so nothing below has to be read charitably.

- **Not a fidelity claim.** No sprite extraction, no background plate, no palette, no segmentation,
  no HUD OCR. Greybox at measured dimensions is the art deliverable of this whole lane.
- **Not a completeness claim.** The capability matrix computes incompleteness; it never caveats it.
- **Not legal advice.** Risk *classification* is a later increment; this pass asks the user for a
  stated legal posture and records it verbatim. **Commercial cloning requires actual legal counsel** —
  jurisdiction, trademark and trade dress are outside everything in this harness.
- **Engine chosen at the engine gate (Godot default).** Every per-engine literal is read from one
  adapter (`reference-engine-adapter.mjs`); runner-owned producers exist for Godot, and a Unity or Web
  route ends `done-unvalidated` until its arc lands, and says so. Do not promise Unity/Web fidelity yet.
- **The target device class is UNANSWERED.** It is carried as a marked seam in the matrix
  (`target-device-class`, `loadBearingAt: I4`). Do not hardcode, default, or infer a device or a
  performance budget anywhere in this pass.

## Raw video never enters your context

Every script writes files and returns **compact JSON**. You may look at **at most three** sanity
frames, and only to confirm the clip is the game the user meant. Never read a frame directory,
never inline a still, never ask a subagent to "watch" the video. This intake proposes **no look**;
a later visual proposal opens and names its frames (`_art-direction.md` § Visual references).

## Step 1 — the title, against stated criteria

Ask for: **name**, **developer**, **reference links** (store page, official site — whatever the user
has), and the **path to one or more gameplay videos** — one clip is the common case, but nothing here
assumes exactly one; a project registers and sweeps whatever clips it actually has (Step 4). Then check
the five selection criteria WITH the user, out loud, and record the answers:

1. **The DIMENSION, and the footage question.** Ask both, out loud, and record the answers
   with the user's words as evidence:
   - **dimension** — 2D, 2.5D or 3D. **A non-2D answer is NOT refused.** This method was built
     and proved end to end on one 2D tile game, so a 3D target marks the route **`unvalidated`**
     — a stated calibration status that travels with every artifact the route produces. The
     dimension-neutral half of the method still applies in full (enumeration guards, the citation
     basis, provenance tags, isolation, committed producers, the extractor's disqualifier
     refusal). The checks whose numbers came from the 2D corpus — the content/container band and
     `reference-compare`'s layout invariants — report **UNVERIFIED rather than PASS**, by name,
     with what each would need to judge. A 2D-calibrated check silently passing a 3D build is
     the vacuous-pass family in a new hat, and that is the thing being prevented — not the run.
     Before starting a 3D route, read `2026-08-11-method-generality-3d-physics.md` in the harness
     dev repo: it classifies what generalises (31 of 40 entries), states the world-scale
     resolution, and sketches the motion invariants. **It is analysis, not a workflow** — nothing
     in it has been run, and the point of proceeding is to find out.

     **One claim in that report is superseded — do not carry it forward.** Its
     `objectCountOverTime` invariant states a count/structure claim is "start-anchored (F1 applies
     verbatim: a count from mid-run measures the remainder)," an unconditional transfer of the 2D
     rule. A later 3D corpus run disproved that transfer for any LATE-anchored property — a level's
     content census, depth, capacity, termination, spawn budget or reveal order: the start frame is
     exactly the frame that HIDES those, not the frame that proves them. **For how to anchor any
     count/structure/shape claim, defer to `reference-measurement-anchoring`'s current rule, not to
     this report** — everything else in it (the generality classification, world-scale resolution,
     camera and art sections) is unaffected and still the right pre-reading.
   - **can further footage be obtained AT ALL?** — **ask this now, not at the absence list.** If it
     cannot, every coverage-limited gap is permanent, the absence list is a dead letter rather than
     a shot list, and the intake report must **lead** with that.
   - **art fidelity posture** — `copy` / `inspired` / `original`. The DIRECTOR'S DECISION about how
     close the build reproduces the reference's ART: `copy` reproduces the reference art, `inspired`
     keeps its shapes under a new theme, `original` is the studio's own art. It decides what
     "matches the reference" means for every art check, and the footage cannot answer it.
   - **layout fidelity posture** — `exact` / `proportional` / `loose`. The same decision for LAYOUT:
     `exact` targets the reference's pixel layout, `proportional` keeps its anchors under the build's
     own metrics, `loose` is the studio's own layout. It decides whether a measured layout constant
     is a target to hit or only a starting point.

   All four are **load-bearing** in the capability matrix — the stamp throws until each carries
   evidence. Pass each as `{state, evidence, value}`; the matrix reads `value` and refuses a posture
   value outside its closed vocabulary.
2. **A template-catalog genre match exists** — `node .playdreams/scripts/match-template.mjs "<title +
   core mechanic>"`. A match is a starting implementation, never evidence of target fidelity.
3. **One core mechanic is identifiable in three minutes or less of footage.**
4. **The user has a legal posture for it, stated — not assumed.** Ask plainly what they intend
   (study, personal build, commercial release) and record their words. If they will not state one,
   the `legal-authorization` dimension stays `unknown` and the intake **blocks**. That is correct.
5. **The distribution posture, stated — not assumed.** Ask which of three the build is headed for,
   and record the answer, because it decides what device-verification tier the release chain owes:
   - **`none`** — no release; a test build installed by hand on a device somebody owns. Device
     verification resolves against **the declared physical device**, and the whole store/growth arm
     (listing, store images, ASO, the store checklist gate) is **out-of-scope-by-decision** — say so
     now, so it reads as a decision rather than as pending forever.
   - **`internal-test`** — a closed/internal distribution track. Physical-device verification plus
     the track's own checks; a device-farm comparison is optional.
   - **`store`** — a public store release. The full release chain applies, and the declared base
     device **must** be farm-reachable or the eventual verification claim reports **UNVERIFIED by
     name** rather than silently passing on a device no farm can reach.

   Unlike criteria 1 and 4, this has no `scope-state`/capability-matrix field yet — record it in
   Step 8's hand-back report (its own line there) so the answer lands somewhere real rather than
   being asked for and dropped.

Resolve the genre through the `pd-game-design-knowledge` MCP (`search_genres` → `get_genre_details`; failures:
`_game-design-knowledge.md`) and report the Direct / Partial / None verdict per the MCP rules, then
persist it: `node .playdreams/scripts/telemetry.mjs verdict --server pd-game-design-knowledge --tool get_genre_details
--match direct|partial|none`. Model tier for the lookup: resolve `research` (`node
.playdreams/scripts/model-router.mjs research`), never hardcode.

**Save `get_genre_details`' markdown VERBATIM** to `.playdreams/var/reference/genre-doc.md`. Step 2
parses that file; it must never be a paraphrase, and no step here may substitute your own knowledge of
the genre for what the MCP actually returned.

Stamp intake as started:

```bash
node .playdreams/scripts/scope-state.mjs stamp-reference-intake --status in-progress \
  --title "<name>" --developer "<studio>" --video "<path>" --links "<url>,<url>"
```

**`--video` takes exactly one path — it is the legacy single-clip field, not the corpus.** On a
multi-clip project pass whichever clip is primary (or the first one filmed) here, and register every
clip, including that one, on the corpus ledger in Step 4 (`add-reference-clip`). `--video` identifies
the project's intake for back-compat with a single-clip project; `referenceIntake.clips[]`, built up
by `add-reference-clip`, is the actual multi-clip record everything downstream reads.

## Step 2 — say what to film, before the footage exists

```bash
node .playdreams/scripts/footage-clips.mjs \
  --genre-doc .playdreams/var/reference/genre-doc.md \
  --genre-id "<taxonomy id>" --genre-name "<genre name>" \
\
  --out .playdreams/var/reference/clip-plan.json
```

**If footage cannot be obtained, pass `--no-further-footage`.** Every clip remedy then degrades to
`no-further-footage-possible` so the brief stops printing shots nobody can take.

Three rules, enforced in code (`footage-clip-catalogue.mjs`):

- **Only the core loop is required.** Everything else raises the ceiling. Never refuse footage, never
  demand a checklist, never stall the intake on a clip the user cannot film.
- **A clip nobody films becomes a NAMED UNKNOWN with a remedy** — never a plausible default, never a
  rule borrowed from the genre entry. The genre document says what to *film*; it is never evidence
  about *this* game. (In the calibration run a generic "puzzle games have an invalid-match rule"
  template would have invented a rule the reference does not have.)
- **The catalogue is derived from the genre, not authored per game.** A match-3, a runner or a merge
  game goes through the same lookup with no new authoring. If the genre lookup returned nothing, the
  brief degrades to the genre-independent clips and says so on its first line — that is the honest
  answer, not a cue to hand-write a table.

**Ads: ask, do not detect.** Ask the user to supply footage with **no ads in it**, and record their
answer in the matrix as `footage-ad-free` — `user-specified`, which the matrix labels
`verification: declared-by-user`. It is a **declaration, not a verified fact**, and nothing downstream
may treat it as measured. There is no ad detector and there will not be one. An ad matters because it
contaminates the palette and art direction later stages derive from these frames, it generates
confident claims about a *different* product, and ad creative is third-party copyrighted material. The
real check is the span review in Step 5: an ad surfaces as a span whose HUD anchors do not match the
game's, and the user should exclude it there.

## Step 3 — store identity (one lookup, identity only)

```bash
node .playdreams/scripts/store-lookup.mjs --title "<name>" --developer "<studio>"
```

One store lookup. No wiki, no reviews, no editorial, no competitive dossier — those are a different
increment and are deliberately not built.

Three outcomes, and **two of them are refusals you must surface, not resolve**:

- `resolved` — record `trackId`/`bundleId`, the live version, and `sourceUrl` + `accessedAt`.
- `ambiguous` — two candidates scored within the margin. **Show the user the candidate list and ask.**
  Never pick the higher score yourself.
- `none` / `unavailable` — say so. The user may supply the identity directly; that is
  `user-specified` with their words as the evidence, not `researched`.

**The live version is not the footage's version.** `versionIdentity` returns `unknown` unless the
user states which build the video shows — and `source-version-identity` is load-bearing, so an
unstated one blocks. Ask for it.

## Step 4 — segment the footage into candidate spans

Preflight ffmpeg first (`node .playdreams/scripts/jen-frames-ffmpeg.mjs`); it is the one sanctioned
external binary and it is never assumed present.

```bash
node .playdreams/scripts/footage-spans.mjs --video "<path>" --out .playdreams/var/reference/footage-analysis-<clip-id>.json
```

It normalises to CFR, finds the **generalized** letterbox/pillarbox crop (any bar colour — a white
pillarbox counts), reads scene-cut scores and motion-regime change points, and emits candidate spans
with a `cutStrength` and an `ambiguous` flag. It decides nothing about what a span *contains*.

**Run it once per clip, and always name `--out` yourself.** `footage-spans.mjs` — unlike
`footage-sweep.mjs` below — has **no `--clip-id` flag in this harness today**: without an explicit
`--out`, every clip's analysis silently overwrites the one before it at the same default path. On a
multi-clip project, give each clip's analysis file a distinct name (`footage-analysis-<clip-id>.json`
above) and track which file belongs to which clip yourself — the file does not carry that identity for
you the way `footage-sweep.mjs`'s extraction names do.

**Five things to record here, because everything downstream cites them.**

- **Per clip: resolution, aspect, frame rate, capture device, and BUILD TYPE (shipped vs debug).**
  Differing aspect ratios are **signal, not a discrepancy to reconcile** — the pair is a
  responsive-layout experiment already run, and it also has a hard limit worth stating (if both clips
  are *taller* than the design aspect, horizontal expansion is `UNDETERMINED`).
- **Name and exclude every non-shipped affordance**, with the evidence that decided it and a check that
  it does not displace real UI. A debug capture carries a level selector, wireframes, colliders,
  gizmos, profilers. A **named** exclusion beats a silent one: building a
  game object for something not in the game is the exact failure this stage prevents.
- **The extraction basis.** Sweep the source at its measured native rate — never the container's
  nominal rate — and stamp a stable `extraction` name, one per clip, whatever the project's actual clip
  count turns out to be:

  ```bash
  node .playdreams/scripts/footage-sweep.mjs --video "<path>" --clip-id <clip-id> --out-dir <dir>
  ```

  Run it once per clip the project actually has — one clip or many; there is no fixed count, no fixed
  naming scheme beyond `--clip-id`, and no assumption that a project has exactly one video. Two frame
  sets with the same `f_####` naming already put two agents on different images: `--clip-id` plus the
  stamped extraction name is what makes a bare `f_####` unspellable. Register each swept clip on the
  ledger so it can answer "what footage is this built from?" without inspecting the frames directory:

  ```bash
  node .playdreams/scripts/scope-state.mjs add-reference-clip --id <clip-id> --source "<path>" \
       --sha256 <hex>   # or --bytes N --mtime N for a source too large or remote to hash
  ```

  See [reference-measurement-anchoring](../reference-measurement-anchoring/SKILL.md).
- **The route verifies what is CITED, never runs the producer.** `footage-sweep.mjs` stays hand-run —
  extraction is per-clip human judgement (which spans, what sampling rate) that a caller cannot pick
  automatically. What is automated is the *absence*: `node .playdreams/scripts/footage-sweep.mjs
  --verify-cited [--measurements <path>]` reads which extractions the measurement ledger's four-part
  citations actually rest on and re-verifies each — source video hash unchanged, frame count on disk
  matching the manifest. If the ledger cites **no** extraction at all, this reports **UNVERIFIED**, not
  a pass: proceeding with zero cited extractions is an unasked question, never a clean bill of health.
  `reference-route.mjs` runs this row on its own, later in the pipeline; if it comes back UNVERIFIED,
  the remedy is the producer command above, run for the clip(s) this build actually rests on, with the
  resulting extraction name cited in the four-part citation — the row runs for real from the first
  cited extraction onward.
- **Corpus persistence, checked separately from whether a sweep happened.** "The frames resolve right
  now" and "the frames are still there tomorrow" are different claims — a sweep written to a session
  scratchpad resolves today and is gone the moment the session ends, which reads as fine on the day
  it's checked and is gone the day it's needed. Verify before relying on a corpus, not just after
  sweeping it:

  ```bash
  node .playdreams/scripts/reference-corpus.mjs --verify
  ```

  Each clip reports `present` (persisted, safe to cite), `volatile` (resolves today, gone at session
  end — re-point `--out-dir` somewhere durable), `partial` (only some frames survived), `regenerable`
  (the source and its exact `ffmpegArgv` are still recorded — `--regenerate --apply` replays them), or
  `unresolvable`. Anything but `present` blocks treating the corpus as settled.

  **A second, differently-scoped check answers a different question — do not read one as covering the
  other.** `reference-corpus.mjs --verify` asks whether each clip's *frames* still resolve.
  `node .playdreams/scripts/scope-state.mjs check-reference-corpus` asks whether the *ledger* —
  `referenceIntake.clips[]` — actually describes every stamped extraction, exiting 1 if it under-
  describes the corpus (a clip was swept but never registered, or vice versa). Run both; a clean
  `--verify` says nothing about whether the ledger agrees with what was swept.
- **The progress readout region.** Whatever the HUD uses to count what has been consumed this level
  (`Matches N`, moves left, a wave counter). This is the anchor for an EARLY property only
  (`initial-count`, `resource-budget`): a claim of that kind cites a frame where it reads zero, or is
  stamped `remainder-only`. A LATE property (a level's content census, depth, capacity, termination,
  spawn budget or reveal order) is **not** settled by this readout at all — it needs a registered span
  and a reveal argument; see `reference-measurement-anchoring` rule 2.

**Test each candidate signal channel and record the negative.** The audio track was tested as an event
clock and failed on that corpus (`r = 0.0039` broadband; a level-complete fanfare sat at the 24th
percentile of high-frequency energy) — and it still bought a real fact (continuous music, no fail sting,
no win fanfare, so a loud fail sting in the build would be an invention). **Do not inherit that
negative**: it is corpus-scoped, not a method fact. Re-run the test on the new corpus and record the
statistic either way.

## Step 5 — classify EACH span, then let the user validate the set

There is no global camera model. One clip routinely holds a still menu, a scrolling gameplay stretch
and a cut; collapsing those into one answer is the failure this lane was rewritten to avoid.

**Everything in this step runs through `footage-intake.mjs`.** It is the intake state machine and the
only thing that may issue permission to proceed: it owns the stage progression, calls the refusals,
and stamps a state file with a token derived from the analysis file's actual bytes, the classifications
and the user's selection. **Never act on a `footage-camera.mjs` classification directly** — a
classification is an input to this gate, not a permission. Every downstream stage takes its span set
from `downstream`, which refuses without the post-quality token.

```bash
node .playdreams/scripts/footage-intake.mjs begin \
     --analysis .playdreams/var/reference/footage-analysis-<clip-id>.json \
     --state .playdreams/var/reference/intake-state-<clip-id>.json
node .playdreams/scripts/footage-intake.mjs classify --classifications <your classifications>.json \
     --state .playdreams/var/reference/intake-state-<clip-id>.json
```

**Run this whole step once per clip, exactly as Step 4's extraction and segmentation did.** Every
subcommand here (`begin` / `classify` / `validate` / `register` / `approve` / `plate-op` /
`downstream`) accepts `--state <path>`, defaulting to the shared
`.playdreams/var/reference/intake-state.json`. **A second `begin` with no `--state` overwrites the
first clip's entire state** — its classifications, its validated selection, its registered
shake-only spans, its quality approvals, all of it — because `begin` writes a fresh state object
unconditionally; it does not merge with what is already there. On a multi-clip project, name
`--state` per clip (`intake-state-<clip-id>.json`) the same way Step 4 named `--out` and `--clip-id`.

Classify each span with `footage-camera.mjs` (regimes `static | affine | parallax-zoom | mixed |
unknown`) and hand the result to `classify`. Two independent signals; **when they disagree the
verdict is `unknown`, never an average**. A span that reads `unknown` is reported as unknown — do not
re-run it until it agrees.

Then publish the review and **wait**:

- One contact sheet per candidate span plus its classification verdict → the Companion
  (`companion-publish.mjs`), with the question set: *which spans show the core mechanic · is any span
  the wrong game/screen · is any boundary in the wrong place*.
- **The user selects the span set**, and you record it — nothing else opens this gate:
  `node .playdreams/scripts/footage-intake.mjs validate --select span-02,span-05 --state <the same
  per-clip state path>`. It refuses an unknown id, refuses an empty selection, and refuses mixed or
  ambiguous footage outright until a set is selected.
- A `shake-only` span still requires registration before any plate-class operation — zero net drift
  is what makes shake look safe and is exactly why an unregistered plate built from it ghosts. Record
  it with `register --spans <ids>`; `plate-op --span <id> --operation <what>` refuses until you have.
- Post-registration quality: `approve --metrics <json>`. Any span that fails is **dropped with its
  reason**, and a metric that was not measured fails closed — "not measured" is never "fine". If no
  span survives, there is no approval and nothing may be emitted.
- `downstream` prints the validated, quality-approved span set for the stages that follow, **including
  the `analysisPath` it was validated against, so the printed output is self-identifying even after
  the state file it came from is gone.** Capture this output — write it into Step 5.5's registry, or
  your own notes — **before** running `begin` for the next clip: the state file is workflow scratch,
  not the durable record, and the next `begin` will overwrite it. It refuses with a named refusal
  (exit 1) at every earlier stage, and refuses a state file that was edited rather than earned — if the
  analysis on disk changed, or the selection/registration list was widened by hand, the token no
  longer matches and intake must re-run.

That last check is **tamper-evidence against accident, staleness and skipped steps** — the token is
not keyed and nothing here is authorization. It catches the state drifting from the footage; it does
not stop someone determined to rewrite both.

This human confirmation is **not a formality**. Until the benchmark corpus exists, every detector
here is `experimental` and may not run unattended.

## Step 5.5 — name the spans you will cite

Step 5's `footage-intake.mjs` spans are validated and quality-approved, but their ids
(`span-01`…`span-NN`, restarting per clip) are **candidates, not citations** — the same token names a
different window in every clip's own analysis file. Neither a measurement record nor a report may cite
one directly for a temporal claim. Give every span you will actually reference its own name, in a
small, standalone registry — this is a different mechanism from Step 5's `register`, which is
`footage-intake.mjs`'s own state for shake-only plate operations, not a citation:

```bash
node .playdreams/scripts/reference-spans.mjs --template > .playdreams/var/reference/spans.json
# ...fill it in, per the rules below...
node .playdreams/scripts/reference-spans.mjs --file .playdreams/var/reference/spans.json
```

**When to register one.** Any time a claim is temporal — a rate, a duration, a state, a reveal, or an
enumeration across play. A single instantaneous reading still cites a bare frame; a behaviour,
persistence, census or depth claim cites a **registered span**. This is the mechanism
`reference-measurement-anchoring` rule 2 requires for every LATE-anchored property (`content-census` /
`depth` / `capacity` / `termination` / `spawn-budget` / `reveal-order`).

**What an entry needs, refused otherwise:**

- `id` — kebab-case, at least two parts, naming what the window **shows** (`level-860-clear`, not
  `span-04`). The candidate spelling `span-<n>` — with or without a clip prefix — is reserved and
  refused: it is what Step 5's segmentation emits, and the registry's whole purpose is that a citation
  resolves to exactly one window, which `span-<n>` cannot promise across clips.
- `clip` and `extraction` — which clip, and which sweep of it, the frame indices below belong to.
- `fromFrame` / `toFrame` — resolvable `f_####` bounds, at least two frames apart. A span whose ends
  are the same frame is a frame with a name — the failure this registry exists to prevent. If the
  evidence really is one instant, cite the bare frame instead.
- `boundaries: {start, end}` — the two **observable** transitions the window runs between, in words
  (*"the loading screen clears to gameplay with the HUD counter reading zero"*), never bare frame
  numbers. A boundary nobody can relocate or dispute is a boundary nobody checked.

## Step 6 — the capability matrix

```bash
node .playdreams/scripts/capability-matrix.mjs --observations <your observations>.json
```

Mark **every** dimension `observed | researched | user-specified | defaulted | unsupported |
unknown`, each with the evidence that earned it. Rules the script enforces:

- A dimension you leave out is `unknown`.
- An `observed` / `researched` / `user-specified` claim with **no evidence** is demoted to `unknown`.
  An unlabelled claim is not a weak claim; it is no claim.
- A **load-bearing** dimension that is `unknown` — or merely `defaulted` — **blocks**. A stated
  default is not evidence.
- Non-load-bearing unknowns are carried and counted; while any stands, `mayClaimComplete` stays false:
  nobody may call the game finished.
- **Every unknown carries its remedy** — `remedy`, `remedyKind` (`clip` / `ask` / `design` /
  `out-of-scope`) and `remedyClips`, plus a `remedies[]` list in the verdict. Read that shopping list
  to the user: it answers "what would make this better".
- **Every state is labelled with its channel** — `verification` is `measured-from-footage` /
  `third-party-source` / `declared-by-user` / `stated-default` / `out-of-scope-by-decision`. A
  declaration is never a measurement (`footage-ad-free` carries `declaration: true`). An `observed` row is `measured-from-footage` only when it links a
  reference-measurements id (`"measurement": "M-012"`, or an `M-###` in its evidence); otherwise it
  is `covered-in-footage`, counted in `counts.observedUnmeasured`, and `mayClaimComplete` stays false.
- The clips that were **not** filmed are exactly why `termination-rules`, `capacity-limits`,
  `timed-windows` and `powerups-boosters` exist as their own dimensions: inside
  `core-loop-rules`, one core-loop clip would mark them `observed`. Split out, each is a visible gap
  with a named fix.

Fill honestly. `unknown with a reason` beats a plausible number every time.

**`researched` is a first-class channel, not a weaker `observed`.** A footage-derived build has
exactly two input channels — the FOOTAGE and DOMAIN RESEARCH (the standard set of a real-world
game, a genre convention, what a shuffle/undo/hint normally does). The next project has a video
and research and no reference project at all, so research must be *labelled and cited*, never
smuggled in as if it had been measured. Downstream this same distinction is the art cost ladder's
`research` rung and the `research` provenance/identity tag: distinct from `observed` (seen in the
footage) and from `procedural` (generated from a measured value), and required to carry a `basis`
saying what the claim rests on. The reference **project** — its source, GDD and art — is not an
input on this route at all (harness doctrine, **Builder isolation**).

## Step 7 — stamp the ledger (or record the refusal)

```bash
node .playdreams/scripts/scope-state.mjs stamp-reference-intake --status validated \
  --title "<name>" --spans span-02,span-05 --store-id <trackId>
```

The stamp **throws** unless a title exists, the user validated at least one span, and the matrix has
no load-bearing unknown. It is a gate in code, not a reminder — you cannot narrate past an unknown.

If intake could not get there, record what stopped it and stop:

```bash
node .playdreams/scripts/scope-state.mjs stamp-reference-intake --status refused \
  --refusal "mixed footage; the user did not select a span set"
```

## Step 8 — hand back the intake report

Present, in this shape, and then hand control back to the user:

```
## Reference intake — <title>
- Identity: <resolved|ambiguous|user-specified> — <developer>, <bundleId>, live v<version> (<sourceUrl>)
- Footage: <n> candidate spans, <m> validated by you — regimes: <span-02 static, span-05 affine (shake)>
- Core mechanic: <one sentence, from the validated spans>
- Genre / template: <taxonomy id> — template <matched:<id> | none>
- Legal posture (your words): "<verbatim>"
- Distribution posture: <none|internal-test|store> — <what this means for device-verification tier,
  from Step 1 criterion 5>
- Clips: supplied <core-loop, …> of <n> the genre calls for — ads: <declared ad-free by you | not stated>
- Capability: <k> load-bearing dimensions evidenced, <j> carried unknowns — completeness: <blocked|incomplete>
- Still unknown, and what would resolve it:
    - <dimension> — <remedy, verbatim from the matrix>
    - <dimension> — <remedy>
- Next: <Civi writes docs/game-brief.md from the validated spans> | <BLOCKED on: ...>
```

The remedy lines are not optional garnish — they are the deliverable that turns "we could not
determine X" into "film Y and we can". Print every one, in the matrix's own words.

**If `footage-obtainable` is false, that line leads the report**, not the summary: no remedy of kind
`clip` can be acted on, every coverage gap is permanent, and `mayClaimComplete` is false for the life of
the project.

From here the project is an ordinary **production-lane** project: Civi's brief and GDD, Gate A/B, the
engine gate, technical design, Gate C. The intake report is the evidence those stages design against —
it does not replace any of them, and it never skips a gate.

**But the very next step is not the brief — it is the absence list.** Intake says what we know;
[reference-absence-list](../reference-absence-list/SKILL.md) says what we cannot know, classifies why,
and requests footage for the coverage gaps **before production starts**. That order is enforced:
`reference-absence-gate` blocks the first new game-code file in a reference-lane project until
`reference-absence.mjs` exits 0.
