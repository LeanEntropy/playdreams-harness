# Web engine — targeted versions & vendored-skills pin

| Field | Value |
|---|---|
| Targeted framework (2D, now) | **Phaser 4** (`4.2.x`, release "Giedi") |
| Targeted framework (3D, Phase 2) | **three.js** (`r185`-class; `WebGPURenderer` still experimental — WebGL2 stays the default renderer until it's stable) |
| Build tooling | **Vite** + **TypeScript** (strict) + **Biome** (lint/format) + **Playwright** (smoke/QA) |
| Vendored official skills pin | `phaserjs/phaser` commit `539e718ef0c19ddb0777645f2a470eccc8715691` (2026-06-29) |
| Risk level | **MEDIUM-HIGH** — Phaser 4 ecosystem is younger than v3; burn-in on the first 2-3 prototypes before hardening any gate |
| Last review | 2026-07-03 |

## Why Phaser 4, not v3

The fork this lane was seeded from (`LeanEntropy/threejs-phaser-game-skills`) pins Phaser 3.80.
This harness targets **Phaser 4** instead: the official agent skills in `phaserjs/phaser` (vendored
under `agent-extensions/phaser-skills/`) target v4, and a greenfield lane carries no v3 legacy to
preserve. `agent-extensions/phaser-skills/v3-to-v4-migration/` is the authoritative diff if you ever
port v3 code or third-party v3 examples into a prototype.

## Vendored skills — never live-routed

`agent-extensions/phaser-skills/` is a **pinned snapshot**, not a live source. It is:
- MIT licensed (`https://github.com/phaserjs/phaser`, `skills/` subtree).
- Copied verbatim at the commit above — do not hand-edit its contents.
- Refreshed **deliberately** (a conscious re-vendor + attribution update), never auto-synced.

See `agent-extensions/phaser-skills/ATTRIBUTION.md` for the full provenance record.

## three.js (Phase 2)

Seed sources for when the `threejs-vite` template + `_threejs-engineering.md` deep-dive get filled
in: the user's fork's `threejs-*` skills (workflow/QA wisdom) and `three` `^0.184` (r184/r185-class)
from the fork's `threejs-vite-game` scaffold (API truth). No three.js template ships in Phase 1 —
see `agent-extensions/_threejs-engineering.md`.

## Required reading for code-writing agents

Before writing any TypeScript/Phaser game code in this lane:

1. Read `agent-extensions/_web-template-contract.md` — the normative contract every template
   (and therefore every prototype) must satisfy.
2. Read `agent-extensions/coding-standards.md`.
3. If your knowledge of a Phaser API predates 4.2, verify via `context7` MCP or
   `agent-extensions/phaser-skills/` before assuming a method exists — v4's renderer/filter/tint
   API surface is a substantial rewrite of v3 (see `v3-to-v4-migration/SKILL.md`).
