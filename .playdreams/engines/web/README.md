# Web engine module

Makes **web** (Phaser 4 for 2D, three.js for 3D) its own engine **track** beside Godot and Unity:
near-vanilla Claude Code, no gates. Selected with `install-into <dir> --engine web` or
`/select-engine web` (`scripts/engine-switch.mjs web`, which applies `scripts/engine-track.mjs web`). What the track composes — settings
with three hook families, three MCP servers, the slim CLAUDE.md, the short skill/agent/command lists —
is listed in **`track.json`** and explained in `agent-extensions/_web-prototype-flow.md` (which also
holds the migration note for older web installs).

The normative reference for this module is `agent-extensions/_web-template-contract.md`; the full
design doc (web engine lane, 2026-07-03) lives in the harness source repo, not in installed projects.

## What this module provides

- **`track.json`, `settings.json`, `CLAUDE.md`, `AGENTS.md`, `commands/`, `personas/jen/`** — the
  web track's composition (see above).
- **`mcp.json`** — no engine server, and `base` keeps only `pd-game-design-knowledge`, `pd-asset-bank`
  (asset packs for placeholder art) and `context7` of `mcp-base.json`. Web needs no bundled/required engine MCP: framework docs come from `context7`, and there is no
  running-editor bridge to wrap (unlike Unity) or bundled recipe server (unlike Godot).
  OPTIONAL editor bridge (the GoPeak analog, never a gate): if Phaser Editor v5 is installed, its
  official MCP server (40+ tools) can be added to this fragment by the user — scene editing from
  the agent. Not wired by default: it requires the user-installed editor and nothing in the lane
  depends on it.
- **`VERSION.md`** — targeted Phaser/three.js versions + the vendored-skills pin. Read this first.
- **`agent-extensions/_web-template-contract.md`** — the normative contract every web template
  (Phaser or three.js) must implement: npm scripts, `window.__GAME_TEST__`, determinism, input,
  tuning, assets, tests. Runners and gates are written against this contract, not any one template.
- **`agent-extensions/coding-standards.md`** — TS/Biome/Vite conventions for web game code.
- **`agent-extensions/_phaser-engineering.md`** — distilled Phaser 4 engineering deep-dive (the
  web analog of `_godot-game-engineering.md`): setup, scale/responsive, physics, input, assets,
  juice, performance, the QA gate checklist. Routes to the vendored skills for detail.
- **`agent-extensions/_threejs-engineering.md`** — three.js engineering deep-dive (renderer setup,
  sim-mirror architecture, disposal, lighting, camera, perf, the compositor-warmup capture gotcha,
  WebGPU opt-in path).
- **`agent-extensions/phaser-skills/`** — the official `phaserjs/phaser` skills, vendored verbatim
  at a pinned commit (see `phaser-skills/ATTRIBUTION.md`). API truth for Phaser 4. Never live-routed
  — read on demand, refreshed deliberately.
- **`skills/web-validate`, `skills/web-smoke`, `skills/web-capture`** — overlay skills (projected
  to `.claude/skills/` by `projection-build.mjs`) for the three on-request checks: static
  validation, the runtime smoke test, and screenshot capture.
- **`skills/web-release`** and **`release/`** — the release lane, separate from prototyping: a static
  folder for any web host (`web-release.mjs`), an Android app and a signed AAB through Capacitor 8 or 9
  (`mobile-release.mjs`). It builds from a copy and changes nothing in `prototypes/`. The owner uploads;
  no harness command sends a JS game to a store. iOS goes through
  Capacitor on a Mac or a service such as GitHub Actions. See `docs/publishing.md`.

## Module layout

```
engines/web/
  track.json                            # the web track's composition list
  settings.json CLAUDE.md AGENTS.md     # the web track's seeds
  commands/ personas/jen/               # web /civi, /jen, light /new-game; web Jen
  mcp.json                              # no engine MCP; base opt-out
  README.md
  VERSION.md
  agent-extensions/
    _web-template-contract.md           # the normative contract (single source)
    coding-standards.md                 # TS/Biome/Vite standards + v3->v4 advisory
    _phaser-engineering.md              # Phaser 4 deep-dive
    _threejs-engineering.md             # Phase 2 placeholder
    phaser-skills/                      # vendored official Phaser skills (28 dirs)
  skills/
    web-validate/SKILL.md               # typecheck + lint + advisory v3-API scan
    web-smoke/SKILL.md                  # runtime check (run-web-smoke.mjs)
    web-capture/SKILL.md                # screenshot (run-web-capture.mjs)
    web-release/SKILL.md                # static folder, Android app, signed AAB, Play hand-off
  release/                              # the starting files of a release (web and mobile)
  templates/                            # owned by another workstream (phaser-vite, ...)
```

## How web differs from Godot/Unity here

- **No engine MCP.** Godot bundles `pd-godot-engineering`; Unity requires the user-installed
  Ivan Murzak MCP. Web has neither — framework docs come from `context7`, and template code is
  copied from `engines/web/templates/`, not generated by a recipe server.
- **No running-editor bridge.** Verification drives a real browser (Playwright, loaded from the
  *prototype's* `node_modules` — the harness itself stays zero-dep) against a Vite dev server or a
  production `dist/` build, not an IDE.
- **Explicit prototype scoping.** Many prototypes can live in one workspace repo
  (`playdreams-web-protos/`); every runner takes an explicit `--dir`/prototype id — there is no
  single active project the way a Godot/Unity project root is implicit.
- **Determinism kit is mandatory, not incidental.** `window.__GAME_TEST__` + a seeded RNG util +
  `?testMode=1` are how the runtime gate and Playwright specs assert gameplay progression without a
  screen-reading agent loop.

## Status

Phase 1 (this module): engine module scaffold + overlay skills + vendored Phaser skills. Runners
(`web-dev-server.mjs`, `run-web-smoke.mjs`, `run-web-capture.mjs`, `pixel-verdict.mjs`),
engine-branch wiring (`/select-engine`, `engine-detect.mjs`, `new-game` intake,
`verify-feature-gate.mjs`), and the `phaser-vite` template are separate workstreams — see the
design doc's Phase 1 work breakdown for the full list. three.js (`threejs-vite` template, catalog
entries, registry `find/tag/promote`) is Phase 2.
