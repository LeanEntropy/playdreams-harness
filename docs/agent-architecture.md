# Agent architecture

Three agents (Civi, Jen, Dani), one build path (`$write-plan`, then `$execute-plan`), and three gates that stop and ask you. You keep working with Codex as usual; each agent picks up the tasks in its own domain.

The split behind it: **the model reads, judges and writes; the code measures, refuses and records.** Ownership, gates and memory caps are enforced by hooks and scripts, not by asking a model to remember.

## Who is in the room

- **The orchestrator** is your root Codex session. It routes work, reads the gate ledger (`.playdreams/var/state/scope-state.json`) before every dispatch, stamps it after every approval, and hands real work to subagents.
- **Three agents** with their own files: Civi, Jen and Dani.
- **Implementers and reviewers** have an agent file each (`pd-implementer`, `pd-reviewer`) with their fixed rules. They are not personas: you don't adopt them, and each runs as a fresh dispatch.
- **Tim** is the display name of the BMAD GDS game-architect persona. He runs the architecture workflow in the main session; he is not a fourth agent.

## The three agents

All three run on Opus. **Adopt** one in your session (`$civi`, `$jen`, `$dani`) to talk and do light work, or let the orchestrator **dispatch** it as an isolated subagent for a heavy deliverable (a full GDD, an art set, a store listing).

| Agent | Role | Owns (single writer) |
|---|---|---|
| **Civi** | Game designer: discovery, scope, GDD, features, narrative, economy, post-build reconciliation | `docs/GDD.md`, `docs/features/*.md`, `docs/features/*.contract.json`, `docs/features/_unowned.json`, `docs/backlog.md`, `docs/balancing.csv`, `levels/**`, `game-pillars.json`, `economy-model.json` (+ generated `docs/economy/`), the design fields of the gate ledger, `.playdreams/var/civi/design-log.md` |
| **Jen** | Art director: visual direction, UI and theme, generated art, VFX plan, screenshot verdicts | `.playdreams/var/jen/art-direction.json`, `.playdreams/var/jen/vfx-plan.json`, `scenes/ui/**`, `scripts/ui/**`, `assets/**`, `themes/**`, theme `.tres`, generated `art/`, `.playdreams/var/jen/art-log.md` |
| **Dani** | Growth lead: store presence, positioning, growth model, UA verdict and follow-up | `fastlane/**`, `store-bundle/`, `art/marketing/**`, `docs/marketing/**`, `.playdreams/var/dani/**` |

The rest of the map: the architecture workflow writes `docs/technical-design.md` while it runs; the orchestrator writes the gate fields of the ledger; implementers write gameplay `.gd`, system, entity and autoload scenes, and `tests/`.

Rules:

- **One writer per file.** To change a file you don't own, request it (`nextSteps` in a dispatch return). A hook classifies every write by owner.
- **Read-only across lines.** Dani reads Civi's `economy-model.json` and never writes it. Civi and Jen can query the Godot engineering tools read-only, to check feasibility without a dispatch.
- **A scene that needs code and UI is sequenced:** the implementer scaffolds it, then Jen restyles it.
- **Each skill has one owner**, listed in `.playdreams/personas/capabilities.json` under `skills.owners`.

Persona sources live in `.playdreams/personas/<agent>/agent.md` (plus `_base/` and `roles.json`); `.agents/skills/<agent>/role.md` is generated from them, so never edit it. Your own persona tweaks go in `.playdreams/var/<agent>/persona.md`, which updates never overwrite.

## How code gets built

One build path for features, fixes and prototypes: **`$write-plan`, then `$execute-plan`.** Each task goes to a fresh `pd-implementer`, whose agent file holds the fixed rules and a test-design checklist. To change the rules, edit `.playdreams/workers/pd-implementer.md` or `pd-reviewer.md` and run `node .playdreams/scripts/projection-build.mjs`. To go back to pasting the longer rules into each task, set `"implementerBrief": { "paste": true }` in `.playdreams/config.json`; a later version will remove this way back.

`$execute-plan` enforces:

- **Feature pin:** the work is tied to one feature contract.
- **Tests first:** a real red, then green, with evidence from `node --test`, GUT or Unity's tests.
- **Test integrity:** tests are not weakened to pass.
- **Fix budget:** at most 3 reject-and-fix attempts per feature by default; it survives a restart, and when it runs out the harness asks you.
- **Escalation:** an implementer that fails twice moves up one model tier.
- **Opt-in reviews:** a review runs only on your yes, as a fresh dispatch at a model tier no weaker than the author's (a hook blocks a weaker one). Findings go to `.playdreams/var/reviews/`.

There is no engineering persona: a general worker with the implementer's rules matched one in quality, tokens and time ([Measured results](#measured-results)).

## BMAD GDS: only the design half

The harness vendors a modified BMAD Game Dev Studio (GDS) under `_bmad/`. Only the design half is wired in:

- **Kept:** brainstorm, game brief, GDD, narrative, document-project and investigate (in an adopted Civi session), plus game architecture and implementation readiness (main-session skills).
- **Retired:** stories, sprint, dev-story and code review. The native loop replaces them at the same quality with about 30% fewer tokens. An unfinished GDS story gets a bridge plan at `docs/plans/gds-bridge-<key>.md` on update; finish it with `$execute-plan`.

## Lanes and gates

Lanes, gates and feature contracts are described in [How it works](how-it-works.md#two-lanes).

## Memory

Each agent keeps a log of decisions (Civi `.playdreams/var/civi/design-log.md`, Jen `.playdreams/var/jen/art-log.md`, Dani `.playdreams/var/dani/growth-log.md`) and a small memory file, `.playdreams/var/<role>/memory.jsonl`, with your corrections and proven lessons. An agent gets your standing owner rules (`owner-rule.mjs add --role civi|jen|dani --rule "..."`), what fits its task and the pinned `MEMORY.md` facts in one capped block. Codex's own memory never reaches a dispatch. Full detail: [How memory works](memory.md).

## Release approval

A store upload needs your approval of the release id the harness shows: run `store-deploy.mjs approve` in your own terminal. One approval covers one upload; an agent cannot mint or reuse it. Each upload writes an immutable manifest to `.playdreams/var/release/`. CI needs no approval.

The harness sets no cap on parallel subagents.

## Measured results

Opus 5.5, 3 trials per task, GUT 9.6.0, medians per trial.

| Comparison | Quality | Tokens | Time |
|---|---|---|---|
| Brief vs old wrapper | Equal (acceptance 9/9, regression 3/3) | 374,614 → 275,924 (-26%) | 82s → 61s (-26%) |
| Engineering role vs worker + brief | Equal (acceptance 9/9, regression 6/6) | 311,441 vs 335,094: no real gain | 91s vs 86s: no gain |
| Native loop vs GDS dev-story | Equal (acceptance 9/9, regression 6/6) | 782,749 → 551,598 (-30%) | 146s → 103s (-29%) |

The raw benchmark reports are kept by the maintainers and are not in this repository.
