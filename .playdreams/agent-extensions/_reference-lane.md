<!-- on-demand: The footage-to-game lane (`/start-from-reference`) — how the route runs, the two extra turn-end gates a footage-derived build owes, and the builder-isolation contract. Read when starting a game from a reference game, or when a build carries `referenceIntake.status == "validated"`. -->

# The reference lane (footage-to-game)

The third way into a game: **`/start-from-reference`**, from a **name, a developer, reference links
and one gameplay video**. It converges on the same gate ledger and the same production pipeline as
`/new-game` — Gate A, Gate B, the engine gate, technical design, Gate C — and ends in a GDD. It
differs only in what evidence exists on day one.

**The governing principle:** *do not build against a reference CODEBASE — build against a reference
VIDEO.* The generated game should LOOK roughly like the same game; it cannot have the same code.
Where the video and any reference implementation disagree, **the video wins**.

**Fixed by the route, not chosen:** lane is always **production** (a shipped game has already proven
its core loop — what this needs is implementation quality and feel fidelity, not fun validation). The
**engine is chosen at the engine gate as for any project** (Godot default) and every per-engine
literal — skip set, source set, producers, capture — is read from one adapter
(`reference-engine-adapter.mjs`). **Runner-owned producers exist for Godot**; a Unity or Web reference
route runs but ends **`done-unvalidated`** until its arc lands a runner-bound controls witness and
scene binder, and says so. A 3D reference is **not refused** — it marks the route `unvalidated`, a
status that travels with every artifact it produces, and the checks calibrated on the 2D corpus report
**UNVERIFIED rather than PASS**, by name.

## Two input channels — and only two

The **FOOTAGE** and **DOMAIN RESEARCH** (what the real-world game's standard set is, what the genre
conventionally does, what a shuffle/undo/hint normally means). Research is not a fallback: it is a
first-class source with its own cost-ladder rung and provenance tag (`research`, cited via `basis`),
distinct from `observed` (seen in the footage) and `procedural` (generated from a measured value).
An uncited research claim is an invention. The reference **project** is not an input at all — see
**Builder isolation** below.

Deliberately NOT in this route: asset extraction (**greybox only**), a completeness claim, and any
legal adjudication — **commercial cloning requires actual legal counsel**. Raw video never enters an
agent context; the scripts return compact JSON. Artifacts land in `.playdreams/var/reference/`.

## Where the depth lives — don't restate it here

`/start-from-reference` orchestrates the route step by step; each step invokes the skill that owns it.
Open the command for the order and the exact commands, and the skill for the contract:

| Concern | Owner |
|---|---|
| Route order, ledger init, hand-back script | `.playdreams/commands/start-from-reference.md` |
| Capture brief, spans, camera regime, capability matrix, intake stamp | `reference-game-intake` |
| What the footage CANNOT answer; the coverage shot list that gates production | `reference-absence-list` |
| Citation/anchoring contract for every measured number | `reference-measurement-anchoring` |
| Producing art without shipping contaminated crops | `reference-art-production` |
| Honest verification, the bad corpus, capture ordering | `reference-verification` |
| Provenance-tagged GDD — the terminus | `reference-gdd-terminus` |

A teardown of the reference app's shipped data is a SEPARATE, research-only workflow (`/reference-teardown`, off by default, an optional kit present only where installed); it can feed this route supervisor-side only. This route never needs it.

Stage state is **derived, not stamped**: `reference-stages.mjs` reads the artifacts that already exist
and already validate. `reference-route.mjs` is the one route verifier — a declarative manifest, one
run, one immutable result, and **no way to type a verdict**.

## The two extra turn-end gates

A build whose ledger carries `referenceIntake.status == "validated"` owes two records beyond the
normal `verify-feature-gate` set — `playerDriven` and `artWired`. Every other project is unaffected.
Both exist because a footage-derived build was declared ready while failing a property nothing
measured, so neither is prose any more.

**(1) The shipped game is PLAYER-DRIVEN.**

```bash
node .playdreams/scripts/player-driven.mjs --run --record
```

Launches the real main scene, sends no input, and fails when the picture **permanently and broadly**
changes on its own — permanence, not motion, is the discriminator, so idle animation, particle loops
and shader scrolls pass. Plus a static audit that every autoload and the main-scene script is inert or
command-line guarded on a bare launch. The static half **cannot clear a build** on its own and says so
on exit 1. Pressing Play must give the player the game, never a test driver.

**(2) NO SLOT STILL HOLDS GREYBOX.**

```bash
node .playdreams/scripts/art-wired.mjs --slots <slots.json> --provenance <art-provenance.json> \
     --project <godot-dir> --record
```

Every `accepts:"image"` slot must name the cost-ladder rung that filled it
(`extract|research|procedural|asset-bank|flux|premium|mesh-*`, never `placeholder`; a `research` record
additionally needs a `basis` citation). Each record is corroborated against its file's pixels, so a
greybox cannot wear a provenance stamp, **and the project's own scenes are read to check the art is
REACHABLE** — a slot no scene assigns is an `orphan-slot` (a different defect from a placeholder:
connect it or delete it), and a slot whose scene loads a different, flat file is `scene-loads-greybox`.
**`--project` is mandatory for a pass:** without it the gate reports `ENGINE BINDING NOT CHECKED` and
exits non-zero, because a clean manifest is not a visible game.

Never report a footage-derived build ready without both green. And note what `art-wired` does *not*
say: it passed 17/17 on a build that had never been compared against a reference frame. It asks only
whether a real, non-flat file reaches each slot through a path the engine loads — it is not resemblance
and it is not art review (`reference-verification`).

## Builder isolation

**The builder works from VIDEO + RESEARCH, never from the reference project.** An implementing agent on
a footage-derived build has **no access to the reference game's project** — not its source, not its GDD,
not its art. Only the supervisor comparing the build against the reference holds that access, and **the
method must never depend on it**, because the next project has a video and nothing else. Work produced
with reference access is **deleted and redone** by a fresh agent that had none.

Two controls, and their difference matters.

### (1) The leakage canary — decidable, and the real control

```bash
node .playdreams/scripts/leakage-canary.mjs [--build <dir>]
```

Scans builder output (game source, data, manifests, footage-derived reports) for the reference
implementation's declared vocabulary and FAILS on any hit; it runs as a committed `node --test`.

- **Both the CONTENTS and the NAME are evidence.** A copied file keeps its name, so a binary nobody can
  read is still enumerated and its stem matched.
- **Naming the reference as the source of the video is allowed** — that is a rights record. The config's
  `identity[]` and `vocabulary[]` are disjoint lists precisely so *"names the project"* and *"contains
  its content"* stay different questions.
- **Enumeration is asserted BEFORE the property, and there is no waiver.** Zero vocabulary terms is
  `NOT ARMED` (exit 2) — identity alone measures naming, never content — as are zero files, a root that
  never resolved, and a partial run not accepted with `--allow-partial`. Each root reports a state, so
  *"never resolved"* cannot read as *"scanned and clean"*.
- **The vocabulary is generated on the supervisor side** by `leakage-canary-terms.mjs`, salted so the
  config detects the words without containing them. Because hashed terms cannot be pruned afterwards,
  that generator applies a **recorded selection policy**: a word-count floor, a kind, and exclusion
  against a corpus of unrelated same-engine projects (a term the canary would fire on in the corpus is a
  false positive by construction and is dropped) — plus **`--exclude-observed`**, which drops any term
  nameable from the footage-derived observation record, because the reference's own on-screen content is
  in the video and no after-the-fact scan can tell *"read the source"* from *"read the screen"*.
- **Findings carry a severity.** A bare `symbol` never renders, so it is the finding that implies source
  access; a `file-stem` or `resource-class` may just be a name for something visible.
- **Adjudication cannot rot.** A supervisor who examines a finding records it in `adjudicated[]` with a
  reason: it stops failing the run and stays counted — and a ledger entry that matches nothing REFUSES.

**Honest measured result.** Run against a real, legitimately-isolated build, the armed canary produced
**4 false positives and 0 true positives** — all 4 `review` severity, 0 `high`. Term selection is what
moves that number: on a stand-in reference, 407 terms without a corpus produced 1,270 false-positive
occurrences against an unrelated build, where 51 terms with a 4-project corpus produced **0** across
four disjoint projects while still firing on 33 of the 51 in the reference's own source.

### (2) The PreToolUse deny — a speed bump, not a boundary

`hooks/builder-isolation.mjs` inspects command **spelling**, so `node -e`, a child process, git
plumbing, a symlink, an MCP server or a differently-spelled path all walk past it. It stops accidents,
nothing more. Configure with `PLAYDREAMS_REFERENCE_ROOTS` — **never committed**, because the path is
machine-specific and publishing it tells every agent where the protected material is; the supervisor's
session sets `PLAYDREAMS_REFERENCE_ACCESS=1`.

`reference-isolation.mjs --record` writes which isolation this machine actually has:
**`no-declared-root-present`** (no protected root is declared, or none of the declared roots exists here
— **that is all it says**; nothing searched the machine for an undeclared copy) or **`protected-roots`**
(the reference IS here and the installed hook DENIED a probe read). A record made in the SUPERVISOR
session is refused: the one session allowed to read the reference cannot attest the builder's isolation.

**The real boundary is ABSENCE:** the builder's environment does not mount the reference at all.
