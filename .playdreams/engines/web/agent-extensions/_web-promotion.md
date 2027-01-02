<!-- on-demand: the web engine lane's promotion flow — rebuild a proven web prototype in Godot or
Unity. Read before running `/promote` against a web-engine prototype, before authoring a promotion
pack's mechanics-spec/acceptance-criteria, or before a `/new-game` intake consumes a rebuild pack.
Companion to `_web-prototype-flow.md` (the prototype-side lifecycle this promotes FROM) and
`_web-assets.md` (the shared-asset provenance the pack snapshot-copies). Source: web engine lane
design (2026-07-03) Phase 4, harness source repo. -->
# Web promotion — rebuild a prototype in Godot/Unity

This is a **different flow** from `.playdreams/commands/promote.md`'s default: that command flips a
Godot/Unity prototype's `lane` from `prototype` to `production` **in the same project** — the code
that exists keeps running, docs backfill around it. A web prototype cannot do that: Phaser/three.js
code cannot become Godot/Unity code by re-labeling a gate. Promoting a web prototype means
**generating a rebuild pack** — brief, style card, tuning constants, state samples, screenshots, a
mechanics spec, and acceptance criteria — that a **brand-new Godot/Unity project** rebuilds from,
entering the normal production pipeline from scratch. The prototype's TypeScript is never copied in;
only the pack's distilled material is.

## Preconditions

Before generating anything, confirm via the registry (`node .playdreams/scripts/prototype-registry.mjs
status --id <prototypeId>`):
- The prototype exists and its `status` is `active` or `parked` (never `dead`).
- It is **not already promoted** — `promotedTo` is `null`. (The registry's own `promote` command
  refuses a double-promote unless `--force`; check here too, before spending effort generating a
  pack for something already shipped.)
- It is genuinely **playable** — run `web-smoke` on it fresh. Never generate a promotion pack for a
  prototype that doesn't currently run clean.

## Step 1 — generate the pack

Run the generator from the prototypes workspace root:

```
node .playdreams/scripts/promotion-pack.mjs --id <prototypeId> --to godot|unity [--dir <abs>] [--out <abs>] [--no-build] [--force]
```

- `--to godot|unity` — the rebuild target.
- `--dir <abs>` — override the PROTOTYPE SOURCE dir (default: resolved from the registry by `--id`).
- `--out <abs>` — override the output location (default `prototypes/<id>/promotion-pack/`).
- `--no-build` — skip the fresh `vite build` the generator otherwise runs before sampling state/
  capturing screenshots (use only when a build was just verified and you want to save time).
- `--force` — regenerate over an existing pack directory.

Output: `prototypes/<id>/promotion-pack/` containing `pack.json` (`approved: false` until Step 3
stamps it), `brief.md`, `style-card.json`, `tuning.ts` (verbatim), `state-samples.json` (`renderGameToText()`
at t=0/2s/7s under the default seed), `captures/{desktop,mobile}.png`, `assets/` (snapshot-copied
shared assets + provenance, per `_web-assets.md`'s copy-vs-import rule), `tests-reference/smoke.spec.ts`,
and two **stubs** the next step authors: `mechanics-spec.md` and `acceptance-criteria.md`.

## Step 2 — author the two stubs (ONE fresh dispatch)

This is rebuild-fidelity-critical: the new engine's code will be written from these two files alone,
without access to the prototype's TypeScript. Resolve the model first —
`node -e "import('./.playdreams/scripts/model-router.mjs').then(m=>console.log(m.modelFor('architecture')))"`
(`architecture` → **opus**) — and paste the block below into a single fresh `Task` dispatch
(`general-purpose` subagent, opus). Never split this across two dispatches or let a lower-tier model
run it; a wrong or invented constant becomes a silently wrong rebuilt game.

---
You are authoring the rebuild spec for a web prototype being promoted to **<targetEngine>**. This is
rebuild-fidelity-critical: <targetEngine> code will be written from your spec alone, with no access
to the prototype's TypeScript. Every claim you write must trace to source; if you cannot trace it,
mark it **unknown** — never invent a plausible-sounding number.

Read, in order, from `<packDir>` = `prototypes/<prototypeId>/promotion-pack/` and
`<sourceDir>` = `prototypes/<prototypeId>/`:
1. `<packDir>/pack.json` — pack metadata (prototypeId, framework, source, generatedAt).
2. `<sourceDir>/src/config/tuning.ts` — the single source of gameplay constants (also copied
   verbatim to `<packDir>/tuning.ts`; read either copy). Its header comment states the sim-space
   convention (units) — carry that statement forward, don't reinterpret it.
3. `<sourceDir>/src/game/sim.ts` — the fixed-timestep sim: entity update order, collision handling,
   scoring, spawn logic, win/lose transitions.
4. `<sourceDir>/src/systems/` — input mapping and whatever else exists (camera, audio are
   prototype-specific — if a system isn't there, write "no camera system" / "no audio system" rather
   than inventing one).
5. `<packDir>/state-samples.json` — `renderGameToText()` output at t=0/2s/7s under the default
   seed — your ground truth for concrete numbers (frame counts, entity positions/counts, score).
6. `<sourceDir>/tests/smoke.spec.ts` (also at `<packDir>/tests-reference/smoke.spec.ts`) — every
   `expect(...)` here is a proven behavior and acceptance-criteria material.
7. `<packDir>/captures/{desktop,mobile}.png` — visual reference only (composition/HUD layout), not
   a source of numeric fact.

Write two files into `<packDir>/`, replacing the stubs:

**`mechanics-spec.md`** — engine-agnostic (no Phaser/TS/Godot/Unity API names), covering: input map
(every `injectInput` action and the device gesture that triggers it); camera rules (state "single
fixed viewport, no camera" if that's what the code shows); physics/collision constants **with units
stated explicitly** (carry `tuning.ts`'s sim-space convention forward verbatim); timing windows
(round duration, cooldowns, invulnerability frames, sourced); spawn tables (what spawns, how many,
placement/margin/distance rules); scoring formulas (exact arithmetic from `sim.ts`, not a paraphrase);
entity taxonomy (every `entities[].type` string, with radius/behavior); state machines (`mode`
transitions and their triggers); audio event map (or "no audio in this prototype"); UI flow (HUD
elements, menu/overlay states).

**`acceptance-criteria.md`** — a numbered list of engine-agnostic, testable behavioral assertions.
Every item MUST cite one of two sources:
- a real `expect(...)` in `tests-reference/smoke.spec.ts` (e.g. "given seed 42, the player's x
  increases by more than 5px within 500ms of a sustained `right` input — smoke.spec.ts:137"), or
- a concrete delta between two `state-samples.json` timestamps (e.g. "given seed 42, at t=2s the
  frame counter reads <value>±1 — state-samples.json t=2s").
List anything useful-but-unsupported under an "Unverified / needs a new sample" heading instead of
asserting it as fact.

Honesty rules (binding): every numeric claim cites `tuning.ts`, `sim.ts`, `state-samples.json`, or
`smoke.spec.ts`. Anything unverifiable from these inputs is marked **unknown**, never guessed.

Report back: which sections you wrote in each file, and every item marked unknown (the user needs
to see the gaps).
---

## Step 3 — stamp it (the user's `/promote` is the approval)

The web track has no gates: asking for `/promote` IS the approval. Stamp the pack and the registry,
in this order:
  1. `node .playdreams/scripts/promotion-pack.mjs --stamp-approved --id <prototypeId>`
  2. `node .playdreams/scripts/prototype-registry.mjs promote --id <prototypeId> --to godot|unity`

Then show the user the pack's path, its contents list and anything marked unknown, so they know what
the production project will rebuild from. If they want changes, revise and re-stamp — their call.

**Registry pointers, both directions.** The pack already records where it came from (`pack.json`'s
`prototypeId`/`source`). Once the new engine project actually exists (after `/new-game` consumes the
pack — below), record the destination back on the prototype side too:
`node .playdreams/scripts/prototype-registry.mjs tag --id <prototypeId> --add rebuilt-in-<engine>`
(or an equivalent registry event) — so a workspace `list`/`find` shows not just "promoted" but where
it landed.

## Step 4 — consumption: a fresh `/new-game` rebuilds it

`/new-game`'s rebuild-pack intake (`.playdreams/commands/new-game.md`) is what actually reads an
**approved** pack: it refuses an unapproved one outright, copies the pack into the new project's
`docs/rebuild-pack/`, seeds `docs/game-brief.md` from `brief.md` + a `mechanics-spec.md` summary,
pre-answers the engine choice (so `/select-engine` isn't asked again once Gate B is reached), and
notes `acceptance-criteria.md` as story/test material. `style-card.json` seeds Jen's Gate-A art
direction proposal instead of her drafting one from nothing.

**This is a normal production game from here on** — Gates A/B/C all apply in the new project exactly
as they would for any production-lane build. The pack is **input material that shortens discovery
and tech design**, never a bypass of the gate ledger, the review loop, or MCP consultation. A rebuilt
mechanic still needs its own tests, its own review (on the owner's yes), its own boot-smoke/capture — the
pack proves the mechanic was fun once in Phaser/three.js, not that the Godot/Unity implementation is
correct yet.
