<!-- on-demand: the web track — how a web workspace runs. Read before starting a web prototype. Companion to `_web-template-contract.md` (code contract) and `_web-assets.md`
(shared-asset semantics). -->
# The web track

**Web is its own track, and the engine is the track.** There is no lane question, no `/proto`, no
gate ledger: a web workspace is a light setup. Start one with
`node .playdreams/scripts/install-into.mjs <dir> --engine web` (or `/select-engine web` in an
existing install), open Codex there and run `/new-game` or just describe the game. Godot and Unity projects, including
their prototype lane, are unaffected.

What the web track composes (`engines/web/track.json` is the list; `scripts/lib/engine-track.mjs`
applies it at install, update and engine switch):

- **Checks — three kinds only:** `block-secret-reads` (before a tool), the telemetry loggers
  (`log-mcp`, `log-dispatch`) and the memory pair (`session-memory` at session start,
  `precompact-save` before compaction). None at the end of a turn, no gate.
- **MCP:** `pd-game-design-knowledge`, `pd-asset-bank` (CC0 asset packs for placeholder art; both
  hosted, need the PlayDreams key — `pd-key.mjs status`) and `context7`.
- **Agents:** Civi (design) and Jen (art on request: an asset-bank pack, web CC0, or the fast
  low-quality gpt-image-2.5-flare path).
- **Skills:** `brainstorm`, `web-validate`, `web-smoke`, `web-capture` — run when asked; and
  for a three.js world only (Jen): `world-taste` (20 numbered looks, a slop list for judging
  captures) and `world-taste-threejs` (scene recipes, starter kit, browser check). Never for Phaser/2D.
- **Commands:** `/new-game` (optional), `/civi`, `/jen`, `/promote`, `/save-context`, `/save-context-with-prompt`,
  `/update-playdreams-harness`, `/eject-harness`, `/playdreams-keys` (Art Studio on the Keys page).
- **Manual:** `engines/web/manual.md`, without the common doctrine.

## The loop

1. `node .playdreams/scripts/prototype-registry.mjs new --id <slug> [--framework phaser|three]` —
   scaffolds `prototypes/<slug>/` from `engines/web/templates/<framework>-vite/`.
2. `node .playdreams/scripts/web-dev-server.mjs start --dir <abs prototype dir>` and iterate (HMR).
3. Checks when you want them: `web-validate`, `web-smoke`, `web-capture`.
4. Park or kill: `prototype-registry.mjs status --id <slug> --set parked|dead`. Ship to production:
   `/promote` (rebuild pack, `_web-promotion.md`). **Shareable link (on request):**
   `node .playdreams/scripts/web-release.mjs init --id <slug>` once, then `build --id <slug>`, and
   `verify --id <slug>` just before the upload. The user uploads the folder it prints to any static
   host; there is no deploy command (`docs/publishing.md`). Never upload `prototypes/<slug>/dist/`:
   it holds source maps, which show the source code. An Android app or a signed file for Google Play: the
   `web-release` skill.

Each prototype is self-contained (copy `prototypes/<id>/` anywhere and `npm install && npm run build`
works) — plain guidance; `node .playdreams/scripts/game-dir-doctor.mjs --prove --game prototypes/<id>`
checks it on request.

**Secrets never reach the client** — built into the runners, no hook: the dev server, smoke and capture
children get no secrets; client-prefixed keys (`VITE_`, …) are pre-checked against secret
names and values; `dist/` and whatever else a build wrote is scanned. A build you run by hand is not checked — run
it as `node .playdreams/scripts/env-run.mjs --web --root <prototype dir> -- npm run build`. Details:
`_env-config.md` § 4.
