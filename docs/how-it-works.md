# How it works

Engines, lanes, gates, feature contracts and the three ways to start. Who owns what: [Agent architecture](agent-architecture.md). The whole system on one page: [`harness-architecture.svg`](harness-architecture.svg).

## What it is

PlayDreams sits underneath your normal work with Claude Code. Your root session is the **orchestrator**: it keeps a gate ledger (`.playdreams/var/state/scope-state.json`), routes each task to the agent that owns it (design to Civi, art to Jen, growth to Dani) and dispatches isolated subagents for real work. The workflow is enforced by `PreToolUse`/`Stop` hooks that block on real conditions, not by prompting.

## Engines

| Engine | Versions | Notes |
|---|---|---|
| **Godot** | **4.6+** (newer versions accepted, labelled untested until verified) | The version comes from your Godot binary, per project; an existing project is never migrated underneath you. Engineering tools run locally in the `playdreams` server. |
| **Unity** | **6+** | Bring your own project. The Ivan Murzak Unity MCP is required: `/select-engine unity` refuses until it is reachable. `tool-currency.mjs install` installs its CLI. |
| **Web** | **Phaser 4** (2D), **three.js** (3D) | Vite, TypeScript, Biome and Playwright. Ships to web, Android and iOS (iOS through Capacitor, on a Mac or a service such as GitHub Actions). Prototype-lane-first, many prototypes per workspace. No engine MCP. |

- Pick the engine at the engine gate with `/select-engine`; it recomposes `.mcp.json` (restart Claude Code after).
- An install gets only the files its engine uses, and needs `--engine godot|unity|web` when the project declares none.
- Switch in place with `node .playdreams/scripts/engine-switch.mjs <godot|unity|web>` (refuses a dirty tree unless `--force`).
- Targets (web, Android, iOS, Windows, any subset; Windows is Godot only) are declared per project at intake; the harness assumes none.

Install steps per engine: [Engine setup](engine-setup.md).

## Two lanes

- **Production** (default): the full gated pipeline. Right for proven loops (genre builds and clones), which need implementation quality more than fun validation.
- **Prototype:** for original mechanics. A 1 to 2 page brief, no Gates A/B/C, greybox art, build and playtest first. `/promote` backfills the design docs and moves it to production.

Both keep the runtime gates: the game must always run.

## The gate model

```
/new-game -> Discovery (Civi) -> Visual direction (Jen)      [GATE A: art direction]
          -> GDD + features (Civi)                           [GATE B: the design]
          -> /select-engine                                  [engine gate]
          -> Technical design (GDS architecture)             [GATE C: implementation readiness]
          -> /write-plan -> /execute-plan per feature  ||  visual track (Jen)
          -> /reconcile (design docs vs. what shipped)
```

**Gates A/B/C stop and ask you.** Nothing auto-approves them; a "no" sends one revision to that gate's owner, then asks again. The other gates are structural:

- **Engine gate:** no architecture work until the engine is resolved.
- **Template-scan gate:** the first new `.gd`/`.tscn` waits until `match-template.mjs` has run. For a proven genre, cloning a starter game from the catalog is the default.
- **Reviewer floor:** a reviewer never runs on a weaker model than the author.
- **Proof before done:** the command that marks a production feature done refuses while smoke, tests or a capture are missing, failed or older than the code, and names what to run. Only you can close it anyway, with `--unverified "<reason>"`; it then shows as "done, not verified" until the proof exists.
- **Turn-end verify gate:** a production turn that marks a feature done must have recorded validate, runtime smoke and a capture. On Godot and Unity, if you change finished code, the turn stops once and names the checks to run again. End it again to accept the change.
- **Release gates:** a mobile store upload needs launch-and-render evidence from the packaged, signed build.

**Code review is opt-in.** A feature's routine proof is its tests plus the runtime gate. The orchestrator proposes a review and waits for your yes.

## Feature contracts

A settled feature can carry a contract, `docs/features/<id>.contract.json`, owned by Civi: your rules **verbatim**, the files each rule covers and the checks that prove it. Opt-in; projects without contracts are unaffected.

- **Reaches every agent:** a whole line `FEATURE: <ID>` in a dispatch injects the rules word for word. An over-long contract is refused, never truncated; `CLAUSES:` narrows it.
- **One record of decisions:** approvals and comments go into a hash-chained event store (`feature-events.mjs`). Only your own words count.
- **Whole-screen regression checks:** a check must be proven to fail on the old bad revision before it counts.
- **Build verifier:** a `--release` build warns while any feature check fails, and the store upload refuses it.
- **Advisory:** `feature-trace.mjs` lists rules no test covers; a review choice that would change a settled design is labelled and never pre-selected.

Details: `.playdreams/agent-extensions/_feature-contracts.md`.

## Three ways to start

| | Command | What it needs |
|---|---|---|
| From an idea | `/new-game` | Any engine, either lane. |
| From existing code | `/test-existing-game <path>` → `/install-to-existing-game <path>` → `/setup-game` | Godot or Unity. Refuses unsupported engines before touching anything; never edits your game code. Needs a current GDD (Civi helps you write one). |
| From a reference game | `/start-from-reference` | Name, developer, links and **one gameplay video**. Validated on Godot; Unity and web builds end marked unvalidated. Production lane, greybox art. Commercial cloning still needs real legal counsel. |

### Art-only install

For an artist who wants only the Art Studio:

```bash
node .playdreams/scripts/install-into.mjs <folder> --profile art
```

It installs the `playdreams` server, an art-studio Jen, the art skills and hooks, and a short `CLAUDE.md`; no engine, gates, Civi or Dani. Start Claude Code in the folder and say "start the art studio". Paid generation waits for the artist's Approve click. To make it a full game project later: `install-into.mjs <folder> --engine godot` (or `unity`, `web`).
