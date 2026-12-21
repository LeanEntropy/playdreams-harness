---
name: reference-absence-list
description: Before a line of game code, say what the footage CANNOT answer — a screen inventory, every gap classified resolution / coverage / unfilmed / observability, and a coverage argument per element family derived from the game's own rules. Coverage gaps trigger a footage request BEFORE production starts. Run from /start-from-reference straight after the intake stamp, or on request ("what don't we know", "what should I film next").
globs: [".playdreams/var/reference/**", ".playdreams/var/state/scope-state.json"]
---
<!-- GENERATED from .playdreams/skills/reference-absence-list/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# The absence list

**The pipeline's shortfall is COVERAGE, not method.** The first footage-derived build invented tray
capacity, full-tray behaviour, the termination rules, the level layout and the combo window — measured
precisely, from a game whose endings nobody filmed. Sharpening the analysis could not have found any of
them. So this step runs **before anything is built**, and its output is a **deliverable**, not a note:

> `.playdreams/var/reference/absence-list.json` — the screen inventory, every question the footage
> cannot answer with its limit kind and disposition, and a coverage argument per element family.

It is enforced. `reference-absence-gate` (PreToolUse) **blocks the first new `.gd`/`.tscn`/`.cs`/`.unity`
file** in a reference-lane project until `reference-absence.mjs` exits 0 over that file.

```bash
node .playdreams/scripts/reference-absence.mjs --template > .playdreams/var/reference/absence-list.json
# ...fill it, per the steps below...
node .playdreams/scripts/reference-absence.mjs --file .playdreams/var/reference/absence-list.json
```

## What this does NOT claim

The script asserts an argument was **written**, names a rule and a discharging event, and carries an
unambiguous citation. **It cannot tell a sound argument from a plausible-sounding wrong one.** Deriving
the argument is judgement and is not automatable; requiring one is. Read them. Do not let the exit code
stand in for having read them.

## Step 1 — sweep the SOURCE at native rate, and stamp the rate

Never a pre-extracted frame dump. On the real corpus, 163 + 156 pre-extracted stills against 8,567
native-rate frames gave 47,499 fully-unoccluded instances and 245 clusters — and the single most
informative frame in the whole recording (board bare, HUD lit) fell in the **gap** between a 2 fps
pipeline's sampling windows. A 1 fps dump once concluded there was no title screen; it is 1.96 s long.
The entire inter-level transition is **one frame**.

- Stream the clip; discard frames as you go. Cost measured: 8,567 full-resolution frames in ~6 minutes,
  zero disk. `footage-unoccluded-sweep.mjs` takes `--clip <mp4>`, **not a frame directory** — use it.
- Record `sweepFps` and `extraction` (a stable name for this frame set) at the top of the list.
- **"Absent" always means "absent at the sweep rate"** and must be written that way. The script's lint
  refuses an absence claim with no rate in its text.

## Step 2 — the screen inventory

`footage-screens.mjs` over the validated spans. One row per distinct screen, each with a **four-part
citation**: `{clip, frame, extraction, fps}`.

**A bare `f_0040` is not a weak citation; it is not a citation.** Two extractions of one clip using the
same `f_####` naming put a supervisor and a builder on different images while both citations read as
correct — and the builder then published a confident, wrong causal story that survived a round of
review. The script refuses a citation missing any of the four parts.

## Step 3 — the gaps, each classified

One row per question the footage cannot answer. `limitKind` is the field that decides what closes it:

| limitKind | what closes it | example |
|---|---|---|
| `resolution` | better pixels — a sharper analysis, a closer clip | is there a disc behind that marker? |
| `coverage` | **new footage and nothing else** — the frames sampled could never have held it | the level-complete screen, when only gameplay frames were sampled |
| `unfilmed` | the element exists but this recording never showed it; carried as `unknown-unfilmed` and filled at a stated lower rung | the tile faces the filmed levels never use |
| `observability` | **nothing** — no footage at any length or quality settles it | absolute world scale, collision shapes, absolute mass, solver config, skeleton topology |

Two rules the script enforces, both of them the difference between a list and a shot list:

- **A `coverage` gap unlocks production ONLY when the footage actually arrives** (`disposition:
  supplied`). **Asking is not answering** — `requested` does not unlock it, because asking for a clip
  and then building anyway is the original failure with an extra step. The two ways out that are not
  footage (`declined-by-user`, `no-further-footage-possible`) each require a recorded **`scopeReduction`**
  naming the claims or features the build is dropping: proceeding without the evidence means proceeding
  without the thing the evidence was for. A coverage gap is load-bearing by default; `loadBearing:false`
  needs a `notLoadBearingBecause`.
- **An `observability` gap may not carry a shot request.** There is no shot. The two honest routes are
  **research** with a cited source, or carried as **`unknown-unfilmed`** with the reading you chose and
  the question written beside it. Neither is a measurement and neither may be reported as one.

If intake recorded `footage-obtainable = false`, every coverage gap is **permanent**, `mayClaimComplete`
is false for the life of the project, and the report **leads** with that rather than burying it.

## Step 4 — the coverage argument, per element family

This is the most powerful idea the exercise produced, and it is one sentence:

> *A tile must be uncovered to be tapped, and a completed level means every tile was tapped, therefore
> every face was fully visible on camera at some moment.*

That converted a search into a **guarantee** — "we looked and did not find it" became "it is not there".
The sweep then corroborated it: smallest kept cluster 6 members, largest 805.

For **every** element family the build will produce art for, record either:

- a `coverageArgument` — the **rule** the game's own mechanics enforce, the **dischargingEvent** that
  discharges it (a cleared level, a completed run, an emptied inventory), and a four-part **citation**
  to a frame where the discharge is visible; or
- `noArgument` — a plain statement that no such rule exists. Then **"not found" stays unproven** rather
  than becoming a fact, and the family's art plans accordingly.

Rules that force an element to be **interactable, complete or on top** before it can be consumed are
coverage proofs. Look for those first.

## Step 5 — hand the shot list to the user

The coverage entries **are** the shot list for the next recording, ordered by what each shot would
settle. Read them out, in the list's own words, and **wait** — a coverage gap answered by a new clip is
worth more than any amount of downstream cleverness. `capability-matrix.mjs` carries the same remedies
per dimension; the two agree because both read `footage-clip-catalogue.mjs`.

Then run the gate one more time and move on:

```bash
node .playdreams/scripts/reference-absence.mjs --file .playdreams/var/reference/absence-list.json
```

Exit 0 unlocks production — it reports **`productionMayStart`** and, separately, **`mayClaimComplete`**,
which stays false unless every gap was closed by footage actually supplied. Exit 1 prints every problem
and every blocker with the field that caused it. The `reference-production-gate` PreToolUse hook refuses
game code (new **and existing**), art writes and design documents until this exits 0.
