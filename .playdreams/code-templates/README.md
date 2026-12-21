# PlayDreams Code Templates

This directory holds **only shared helpers** reused across generated games (e.g.
`ScreenManager.gd`). **It does not contain full game templates.**

Complete starter games (mahjong, match-3, bubble-shooter, flappy, arrow-puzzle,
character-creator, tanks-3d, …) live in the **hosted catalog**, not in-tree. Keeping a
full game tree in this folder is a bug: `install()` walks the filesystem on update and
would copy it into every project, and a `.gitignore` rule (`code-templates/*/`) blocks
committing one.

## Shared helpers currently bundled

- `ScreenManager.gd`, `TouchInputHelper.gd` — single-file utilities, copied as-is.
- `sprite_loop.gd` (`SpriteLoop`), `sprite_death.gd` (`SpriteDeath`) — the Godot frame-sequence
  animation players: load `f_001.png, f_002.png, …` until one is missing, so art is drop-in and an
  empty folder degrades to a still. `SpriteLoop` loops (rest frame, lead-in, swarm desync);
  `SpriteDeath` plays once at a world position then frees itself (static cache + `prewarm()`). Copy
  into `<gameDir>/scripts/fx/`. The frame pipeline that feeds them is
  `.playdreams/agent-extensions/_video-to-frames.md`.
- `popup_kit/` — a skinnable popup/theme kit (framework popup base + component library +
  a deterministic skin emitter, with a procedural StyleBoxFlat fallback tier so a game
  renders correctly before any bespoke art exists). A project adopts it by running
  `node .playdreams/scripts/install-popup-kit.mjs`, which installs the framework tree into
  `<gameDir>/ui/popup_kit/` and registers the `UISkin` autoload. See `popup_kit/README.md`
  for the full slot/skin contract.

## How templates actually flow

1. **Discover** — `node .playdreams/scripts/match-template.mjs "<title / core mechanic>"`
   fetches the hosted index (`$PLAYDREAMS_TEMPLATES_URL/index.json`, falling back to the
   bundled `templates-index.fallback.json` offline) and scores matches by genre + keywords.
2. **Apply** — `node .playdreams/scripts/apply-template.mjs <id>` downloads the tarball,
   verifies its sha256, safe-extracts it, and applies the tree into the **game project**
   (not here). Downloaded tarballs are cached under `.playdreams/.cache/`.

## Adding or changing a template

Templates are published to the external catalog, never committed here. Use
`publish-template.mjs` (harness-dev; `--local` writes to `.local-bucket/` for testing),
then regenerate `templates-index.fallback.json` so the offline snapshot matches the live
index.
