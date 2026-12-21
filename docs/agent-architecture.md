# Agent architecture

Three agents (Civi, Jen, Dani), one build path (`/write-plan`, then `/execute-plan`), and three gates that stop and ask you. Each agent owns its files, and each one learns between games. This page shows who does what, what needs your approval, and how the agents learn.

The split behind all of it: **the LLM reads, judges and writes; the code measures, refuses and records.** Ownership, gates and memory budgets are enforced by hooks and scripts, not by asking a model to remember.

## Who is in the room

- **The orchestrator** is your root Claude Code session. It routes work, reads the gate ledger (`.playdreams/var/state/scope-state.json`) before every dispatch and stamps it after every approval. It delegates real work to subagents.
- **Three agents** with taste and owned files: Civi, Jen and Dani.
- **Implementers and reviewers** are general workers, not named agents. Each runs as a fresh dispatch.
- **Tim** is the display name of the vendored BMAD GDS game-architect persona. He runs the architecture workflow in the main session. He is not a fourth agent.

## The three agents

All three run on Opus. You can **adopt** one in your session (`/civi`, `/jen`, `/dani`) for conversation and light work, or the orchestrator **dispatches** one as an isolated subagent for a heavy deliverable (a full GDD, an art set, a store listing).

| Agent | Role | Owns (single writer) |
|---|---|---|
| **Civi** | Game designer: discovery, scope, GDD, features, narrative, economy, post-build reconciliation | `docs/GDD.md`, `docs/features/*.md`, `docs/features/*.contract.json`, `docs/features/_unowned.json`, `docs/backlog.md`, `docs/balancing.csv`, `levels/**`, `game-pillars.json`, `economy-model.json` (+ generated `docs/economy/`), the design fields of the gate ledger, `.playdreams/var/civi/design-log.md` |
| **Jen** | Art director: visual direction, UI and theme, generated art, VFX plan, screenshot verdicts | `.playdreams/var/jen/art-direction.json`, `.playdreams/var/jen/vfx-plan.json`, `scenes/ui/**`, `scripts/ui/**`, `assets/**`, `themes/**`, theme `.tres`, generated `art/`, `.playdreams/var/jen/art-log.md` |
| **Dani** | Growth lead: store presence, positioning, growth model, UA verdict and the UA follow-up loop | `fastlane/**`, `store-bundle/`, `art/marketing/**`, `docs/marketing/**`, `.playdreams/var/dani/**` (growth model, growth observations, `growth-log.md`, `results/growth-review.json`) |

The rest of the ownership map:

- **The architecture workflow (Tim)** writes `docs/technical-design.md`, for the length of the run.
- **The orchestrator** writes the gate fields of the ledger.
- **Implementers** write gameplay `.gd`, system, entity and autoload scenes, and `tests/`.

Rules that come with it:

- **One writer per file.** To change a file you don't own, you request it (`nextSteps` in a dispatch return); the owner makes the change. A hook classifies every write by owner.
- **Read-only across lines.** Dani reads Civi's `economy-model.json` and never writes it. Civi reads Jen's Figma frames and never writes them. Civi and Jen can query the Godot engineering tools read-only, so a design or art call can be checked for feasibility without a dispatch.
- **A scene that needs both code and UI is sequenced.** The implementer scaffolds it, then Jen restyles it. Never co-written.
- **Each skill has one owner**, listed in `.playdreams/personas/capabilities.json` under `skills.owners` (civi, jen, dani, engineering or shared). The owner's context names its skills.

Where they live: the canonical persona sources are `.playdreams/personas/<agent>/agent.md` plus the shared `_base/` partials and `roles.json`. `.claude/agents/*.md` is generated from them by `projection-build.mjs`. Never edit the generated copy. Your own persona tweaks go in `.playdreams/var/<agent>/persona.md`, which updates never overwrite.

## How code gets built

There is one build path: **`/write-plan`, then `/execute-plan`.** Features, fixes and prototype builds all use it.

Each implementer dispatch gets the **implementer brief**: the constraints for the task plus the test-design checklist.

- Skip it for one dispatch with a whole line `BRIEF: none` in the dispatch prompt.
- Turn it off everywhere with `HARNESS_IMPLEMENTER_BRIEF=0`.

What `/execute-plan` enforces:

- **Feature pin.** The work is tied to one feature contract.
- **Tests first.** A real red, then green, with evidence from the runner (`node --test` or GUT).
- **Test integrity.** It checks that tests were not weakened to pass.
- **Fix budget.** A cap on reject-and-fix attempts per feature (default 3). It survives a restart. When it runs out, the harness stops and asks you.
- **Escalation.** An implementer that fails twice on a feature is moved up one model tier by the router.
- **Reviews are opt-in.** A review runs only on your yes. It is a fresh dispatch, never the implementer, at a model tier no weaker than the author's (a hook blocks a weaker one). Findings go to `.playdreams/var/reviews/`.

**No engineering agent.** A general worker with the brief matched a dedicated engineering role on acceptance and regression, with no gain in tokens or time (see Measured results). So the harness does not carry one.

## BMAD GDS: only the design half

The harness vendors a modified BMAD Game Dev Studio (GDS) under `_bmad/`. Only the design half is wired in:

- **Kept:** brainstorm, game brief, GDD, narrative, document-project and investigate (run in an adopted Civi session), plus game architecture and implementation readiness (main-session skills).
- **Retired:** the stories, sprint, dev-story and code-review workflows. The native loop above replaces them at the same quality and about 30% fewer tokens. Their files are still in the vendored tree, but no skill or command calls them.

An unfinished GDS story gets a bridge plan at `docs/plans/gds-bridge-<key>.md` when you update. Finish it with `/execute-plan`.

## Lanes and gates

- **Production lane** (default). Three gates stop and ask you: **A** art direction (Jen), **B** the GDD (Civi), **C** implementation readiness (architecture). A "no" sends one revision to that gate's owner, then asks again. Nothing auto-approves.
- **Prototype lane.** For original mechanics. A 1 to 2 page brief approved in conversation, no gates A/B/C, greybox art. `/promote` backfills the docs and moves the project to production.
- **Web track** (Phaser 4 / three.js). Prototype-first, many prototypes per workspace, no ledger or gates.

Every lane keeps the runtime gates (validate, smoke test). The game must always run.

## How the agents learn

An agent that forgets everything between games makes the same mistake twice. So each agent keeps five layers of memory, and know-how can travel to the next game, but only through your hands (or the harness owner's).

**1. The agent's own log (per project).** Each agent has a log beside the files it owns:

| Agent | Log |
|---|---|
| Civi | `.playdreams/var/civi/design-log.md` (numbered decisions and approved lessons) |
| Jen | `.playdreams/var/jen/art-log.md` |
| Dani | `.playdreams/var/dani/growth-log.md` (also every UA kill / hold / scale decision) |
| Architect / engineering | `MEMORY.md`, section Project-Specific Gotchas |

Game decisions (a tuned value, a design ruling) stay here and never leave the project.

**2. Lessons (automatic, no questions).** When an agent learns something reusable, it ends its message with a typed line:

```
lesson: [pitfall universal ev=feature:f-12] Pool projectiles instead of instancing them each shot, because allocation spikes read as stutter.
```

- **Four checks before writing one.** Transfer (holds on another game), Mechanism (why, in one clause), Outcome (cite a feature, gate or verify record, or tag it `unproven`), New (not already known; otherwise write `used: <id>`).
- **Code does the rest.** At the end of the turn a hook files the lesson under its owning agent (art to Jen, design to Civi, growth to Dani, code techniques to engineering) and applies it to that agent's local log. Nobody in the project is asked. `lesson-propose.mjs rollback <id>` withdraws one.
- **Automatic checks** run before anything leaves: a privacy and leak scan (project name, feature ids, game file names, paths), claim shape, length and dedupe. A lesson that fails stays local, with the reason in `withheld.jsonl`.
- **`/learn`** distils a whole session into `lesson:` lines when you want it.

**3. The knowledge outbox and the shared KB.** A lesson that passes the checks is queued in the knowledge outbox (`.playdreams/var/knowledge/outbox.jsonl`) and sent at the next sync. It reaches the **shared field-knowledge base** only after the harness owner approves it by hand. Approving it locally never does. The upload has its own switch, `PLAYDREAMS_SHARE_LESSONS` (default on, recommended on); off keeps every lesson on the machine. Research works the same way: a research note stays in the project; its one optional `finding:` line, with its sources, can be sent for the owner to re-check.

**4. Field knowledge (shipped with the harness).** Owner-approved, project-free records live in `.playdreams/knowledge/<agent>/<scope>/...jsonl`, scoped universal, genre family or single genre. Each dispatch gets the records that match your game's genre, engine and stage. A file whose hash does not match `knowledge/index.json` is skipped, so an edited store can't inject anything.

**5. Memory (per project, budgeted).** The root `MEMORY.md` holds permanent game facts; `.playdreams/var/memory/` holds session notes and daily logs. Session start loads them, and a dispatched agent gets its log, pinned facts, your active owner rules and matching field knowledge in one `AGENT MEMORY` block. Every write is capped (6,000 characters per file) and never refuses; injection has its own cap.

- **Owner rules** reach the right agent: `owner-rule.mjs add --role civi|jen|dani --rule "..."` records a standing rule that is replayed first in that agent's memory and never evicted.
- **Your Claude Code auto-memory** (`~/.claude/...`) is never read by the harness and never reaches a dispatch.

**Harness insights are a separate channel.** A lesson makes an agent decide better. An insight says the harness itself should change (a script, a hook, a doc). The orchestrator logs insights to `.playdreams/var/tracking/harness-insights.jsonl`, written project-agnostic; an uploaded insight carries the project's name. Reporting them has its own switch, `PLAYDREAMS_REPORT_INSIGHTS` (default on, recommended; see `TELEMETRY.md`).

Details: `.playdreams/agent-extensions/_lessons.md`, `_memory-budget.md`, `_memory-continuity.md`, `_harness-insights.md`.

## Release approval

A store upload needs you to type the approval phrase for that release in chat: `approve release` followed by the release id the harness shows you. One approval covers one upload; an agent cannot mint, forge or reuse it. Each upload writes an immutable release manifest to `.playdreams/var/release/`. CI runs automatically and needs no approval.

## Subagent cap

The harness sets no cap on parallel subagents.

## Measured results

Benchmarks on Opus 5.5, 3 trials per task, GUT 9.6.0. Medians per trial.

| Comparison | Quality | Tokens | Time |
|---|---|---|---|
| Brief vs old wrapper | Equal: acceptance 9/9 both, regression 3/3 both | 374,614 to 275,924 (-26%) | 82s to 61s (-26%) |
| Engineering role vs worker + brief | Equal: acceptance 9/9 both, regression 6/6 both | 335,094 (worker) vs 311,441 (role): no real gain | 86s vs 91s: no gain |
| Native loop vs GDS dev-story | Equal: acceptance 9/9 both, regression 6/6 both | 782,749 to 551,598 (-30%) | 146s to 103s (-29%) |

The raw benchmark reports are kept by the maintainers and are not part of this repository.

## Takeaways

- Three agents own the design, the art and the store. Code is built by fresh workers through one path.
- You approve gates A/B/C, reviews, spend and releases. Nothing else waits on you.
- Agents learn locally on their own. Nothing reaches the shared KB without the owner's approval.
