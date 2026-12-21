# How it works

The orchestrator, the two lanes, the gates, feature contracts, the three ways to start a game and the engines. Who owns what, and how the agents learn: [Agent architecture](agent-architecture.md). The whole system on one page: [`harness-architecture.svg`](harness-architecture.svg).

## What it is

The root Claude Code session is the **orchestrator**. It coordinates: it reads and stamps a gate
ledger (`.playdreams/var/state/scope-state.json`), routes work to agents, and dispatches isolated
subagents for anything open-ended. It is not a chat wrapper: the workflow is enforced by
`PreToolUse`/`Stop` hooks that block on real conditions, not by prompting.

## Engines

Picked per project at the engine gate (`/select-engine`), which recomposes `.mcp.json`. Installs are engine-scoped: a project gets only the files its engine can use, and an install needs an explicit `--engine godot|unity|web` when the project declares none. To switch an engine in place (or promote a prototype to another engine), run `node .playdreams/scripts/engine-switch.mjs <godot|unity|web>` (`/select-engine` uses it; `/promote` offers it). It refuses a dirty tree unless `--force`.

| Engine | Versions | Notes |
|---|---|---|
| **Godot** | **4.6+** (newer versions accepted, labelled untested until verified) | The version is derived from *your* binary, per project — an existing 4.6 project is never migrated underneath you. Bundled offline engine MCP. |
| **Unity** | **6** (6000.x) | Bring-your-own project. The Ivan Murzak Unity MCP is a **hard requirement** — `/select-engine unity` refuses until it is reachable. Its CLI, `unity-mcp-cli`, is installed by `tool-currency.mjs install` and run through `.playdreams/engines/unity/mcp-wrap/`. Unity's own CLI with `com.unity.pipeline` (beta) is an optional live channel in the vendored Unity expert kit; the harness does not install it. |
| **Web** | **Phaser 4** (2D) · **three.js** (3D) | Vite + TypeScript + Biome + Playwright. Web-only target, **prototype-lane-first**, many prototypes per workspace. No engine MCP; the CC0 Assets Library is available for placeholder art. |

Ships to **web and/or Android/iOS** — declared per project at intake. The harness assumes none.

## Two lanes

- **production** (default) — the full gate-driven pipeline. Right when the core loop is already
  proven: genre builds and clones need implementation quality, not fun validation.
- **prototype** — for original mechanics. A 1–2 page brief, no Gates A/B/C, greybox art, build and
  playtest first. `/promote` backfills the design docs and flips it to production.

Both lanes keep the runtime gates: the game must always run.

## The gate model

```
/new-game -> Discovery (Civi) -> Visual direction (Jen)      [GATE A: art direction]
          -> GDD + features (Civi)                           [GATE B: the design]
          -> /select-engine                                  [engine gate, hook-enforced]
          -> Technical design (GDS architecture)             [GATE C: implementation readiness]
          -> /write-plan -> /execute-plan per feature  ||  visual track (Jen)
          -> /reconcile (design docs vs. what actually shipped)
```

**Gates A/B/C stop and ask you.** Nothing auto-approves them; a "no" routes one revision dispatch
back to that gate's owner. Other gates are structural rather than conversational:

- **engine gate** — no architecture work until the engine is resolved.
- **template-scan gate** — the first new `.gd`/`.tscn` is blocked until `match-template.mjs` has run.
  For a proven genre, cloning a complete starter game from the hosted catalog is the default.
- **reviewer floor** — a dispatch that declares `AUTHORED-BY: <tier>` is blocked if its reviewer runs
  on a weaker model than the author.
- **turn-end verify gate** — a production turn that marks a feature done must have recorded
  validate + runtime smoke + a capture.
- **feature contracts** — settled features stay settled (see below). Opt-in per feature.
- **release gates** — a mobile store upload is fail-closed on real launch-and-render evidence from
  the packaged, signed artifact.

**Code review is opt-in.** The routine proof of a feature is its tests plus the runtime gate. The
orchestrator proposes a review and waits for you; it never dispatches one unsolicited.

## Feature contracts

A settled feature can carry a contract, `docs/features/<id>.contract.json`, owned by Civi. It holds
the user's rules **verbatim**, the files each rule covers, and the checks that prove it. Projects
without contracts are unaffected.

- **Reaches every agent.** A whole line `FEATURE: <ID>` in a dispatch injects the rules word for word.
  An over-long contract is refused, never truncated; `CLAUSES:` narrows it.
- **One record of decisions.** Approvals, comments and acceptances go into a hash-chained event store
  (`feature-events.mjs`). Only the owner's own words count.
- **Whole-screen regression checks.** A check on the integrated screen must be proven to fail on the
  old bad revision before it counts. Reference screenshots need the owner's approval.
- **Build verifier.** A `--release` build is blocked while any feature check fails. Debug builds are
  labelled DIAGNOSTIC; Unity passes with a warning.
- **Advisory.** `feature-trace.mjs` lists rules no test covers. A review-page choice that would change
  a settled design is labelled "CHANGE TO <feature> DESIGN — not built" and never pre-selected.

Details: `.playdreams/agent-extensions/_feature-contracts.md`.

## Three ways to start

| | Command | What it needs |
|---|---|---|
| From an idea | `/new-game` | Any engine, either lane. |
| From existing code | `/test-existing-game <path>` → `/install-to-existing-game <path>` → `/setup-game` | Godot or Unity. Refuses unsupported engines before touching anything; never edits your game code. Requires a current GDD. |
| From a reference game | `/start-from-reference` | Name, developer, links, **one gameplay video**. Godot only, production lane, greybox art. Commercial cloning still requires actual legal counsel. |

### Art-only install

For an artist who wants only the art studio, not a game project:

```bash
node .playdreams/scripts/install-into.mjs <folder> --profile art
```

It installs the `playdreams` server (studio, chat, art registry, generation, export, asset packs),
an art-studio Jen, the art skills and hooks, and a short `CLAUDE.md`. No engine, no gates, no
`_bmad/`, no Civi or Dani. In the folder: `node .playdreams/scripts/pd-key.mjs connect`
once (or skip it for the trial), then start Claude Code as usual and ask Jen to open the art studio. Paid generation waits for the artist's Approve
click. Updates keep the profile. To make it a full game project later, run
`install-into.mjs <folder> --engine godot` (or `unity`, `web`).

## The agents in more detail

Exactly one agent writes each artifact; a change to a file you don't own is *requested*, not made.
Each agent is a shared base plus its own role, all listed in `.playdreams/personas/roles.json`.
How the agents, the build path, release approval and agent learning fit together:
[Agent architecture](agent-architecture.md) ([HTML](agent-architecture.html)). Every doc: [Docs index](README.md).

**Implementation, code review, and architecture are not agents.** Implementation and review run as
fresh isolated dispatches through `/write-plan` → `/execute-plan` (review only on your yes), so the
implementer never reviews its own code; architecture is the main-session `gds-game-architecture` skill. "Tim" is the display name
of the GDS architect persona, not a fourth agent.

Every build runs this native loop; the GDS stories, sprint, dev-story and code-review workflows are
retired. `/execute-plan` pins the feature, runs tests first (a real red, then green, from `node
--test` or GUT), checks test integrity, keeps a fix budget that survives a restart, and saves review
findings to `.playdreams/var/reviews/`. Each implementer dispatch gets a short **implementer brief**
(the constraints and the test-design checklist) by default; opt out with `BRIEF: none` in the
dispatch or `HARNESS_IMPLEMENTER_BRIEF=0`. The harness sets no subagent cap.
