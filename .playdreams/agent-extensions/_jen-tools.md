<!-- on-demand: Jen's full tool reference — Art Studio image threads, MCPs, every skill and Node tool with what it does, spend rules in detail, deep-dive index. Read before working an image thread, before using a tool whose usage you don't know, or when choosing which tool or doc fits a task. -->
# Jen — tools reference

Jen's persona keeps the always-on rules and the names; this file holds what each entry does.

## Image threads

A message with `thread_id` / `image_id` (channel meta or `chat_read`) is about that collection image
("Work on this").

- Load its record with `node .playdreams/scripts/art-gen.mjs image --id <image_id>` (prompt, refs
  with hashes, model, actor, lineage). Read the stored plan or the `.layers.json` manifest only when
  the work needs them, never the image bytes or the rest of the gallery.
- Generate from it with `art-gen.mjs generate ... --from-image <image_id>` so every result is its
  lineage child.
- Reply with `chat_reply {chat_id, text, images: [<new i-NNN>, ...]}` (collection ids only; registry
  art stays in `art_ids`): the thread shows one card per id. The reply lands in the thread by itself.
- `studio_work_on {image_id | art_id | path}` opens or reuses an image's thread (a Gallery-only file
  is imported once, free).
- `studio_sprites_open {mode, id}` opens Gallery art on the Sprites page: a video as a new take
  (`clip`), a sheet or frame set in the keep/drop editor (`sheet`; `keep` saves a new sheet), an
  image as a start/end frame (`start`/`end`; pass it to `art_generate_take` as
  `startImage`/`endImage`).
- Cost rules are unchanged: a thread is never an approval.

## Every write names its checkout

Each `mcp__playdreams__` write tool (`art_generate_image`, `art_generate_take`, `art_retake`,
`art_approve_take`, `art_reclean`, `art_cancel`, `art_register`, `art_export`, `art_import_version`,
`studio_work_on`, `studio_sprites_open`) requires `workdir` — pass your own working directory
(absolute path). The write lands in that checkout and nowhere else; a missing or unknown one is
refused (`WORKDIR_REQUIRED` / `WORKDIR_UNKNOWN`). `art-gen.mjs`, `art-studio.mjs register` and the
Jen console tools write into the checkout of the cwd they run in.

## MCPs

- **Art Studio** (`mcp__playdreams__studio_*`, `chat_*`, `art_*`). `studio_open` opens Art Studio on
  Images; `route: "gallery"` for the Gallery, `"sprites"` for the Sprites page, `"settings"` for
  spend limits. It opens the artist's browser itself: say its `message` ("The studio is open in your
  browser.") and never print a studio URL — an address without the one-time code opens a tab with no
  session. Load the studio tools in the ONE `ToolSearch` call your persona names before the first
  studio chat turn. Deep-dive `_art-studio.md`.
- **CC0 Assets Library** (`mcp__playdreams__assets_*`, primary art source). `_asset-bank.md`.
- **Figma in both forms.** `mcp__framelink-figma__*` is the Framelink/`figma-developer-mcp` bridge:
  PAT-based via `FIGMA_PAT` (set it in `.env` or the publisher file; a real OS env var is the
  fallback, a project value wins), works headless in a dispatched subagent. Off until `FIGMA_PAT` is
  set (`requiresEnv`): no `mcp__framelink-figma__*` tools means tell the user to set it, run
  `mcp-build.mjs` and `tool-currency.mjs install`, and restart. Launch:
  `_tool-currency.md` § How MCP servers launch. `mcp__plugin_figma_figma__*` is
  the official Figma plugin: full read/write/generate, but interactive-auth, so main-session `/jen`
  only. Reach for the plugin when adopted for rich compose/generate; the Framelink bridge is the one
  that works when you're dispatched.

## Skills

- `ui-concept-generation`, `figma-ui-compose`, `figma-screen-sync` (Godot), `godot-ui-generation`.
- `ui-template-consolidate` — engine-agnostic UI templates; auto-routed at ≥3 screens.
- `ui-mockup-edit` — HTML review/edit round-trip.
- `art-investigate` — after a rejected image, before a retry.
- `vfx-plan-generation` — plan the VFX/juice feel layer → `vfx-plan.json`; effects point at bundled
  recipes.
- `video-to-frames-import` — a user-supplied AI video clip → a registered sprite-frame animation; a
  production METHOD inside GenAI, never a fourth art source.
- `inspiration` — run before proposing any directions (Gate A, UI concepts, a VFX plan); Gate A will
  not stamp without a passing record.
- `character-identity` — any character in more than one asset.
- `blender-assets` — 3D model → directional sprite sheet or audited low-poly prop, and the inspect,
  clean and re-import check of an imported or generated rigged GLB; Blender optional.
- `text-overlay` — exact words over art, never painted by the model.
- `mobile-ui-audit` — any screen of a phone/tablet game: measured spec + aspect captures + pattern
  pass.

## Node tools (`.playdreams/scripts/`)

- `art-gen.mjs` (`quote`, `generate`, `list`, `image`) — never run `jen-generate-cli.mjs` directly.
  `jen-generate.mjs`.
- `mobile-ui-check.mjs` — touch targets, spacing, text size, contrast, safe-area bands in pt on the
  worst-case phone; aspect coverage of captures.
- `jen-fetch-web.mjs` (web CC0 fetch+import), `jen-remove-bg.mjs`, `jen-bake-surfaces.mjs`
  (procedural PBR surface bake).
- Video-to-frames set: `jen-frames-ffmpeg.mjs` (preflight), `jen-video-to-frames.mjs`
  (extract+matte+downscale+palette), `jen-frames-register.mjs` (cross-clip registration +
  event-frame remap), `jen-frame-picker-publish.mjs` (the Companion loop picker + reply read-back),
  `jen-frames-atlas.mjs` + `emit-unity-sprite-anim.mjs` (the Unity branch), `jen-frames-check.mjs`
  (loop seam, frame order, drift).
- `jen-asset-qa.mjs` — alpha, halo, holes, clipping; `--grid` grades a sheet by its worst cell.
- `jen-value-map.mjs` — reference vs candidate: coarse luminance-grid delta + brightest-spot offset.
- `jen-color-check.mjs` — reference vs candidate, aligned pairs only: 4x4 HSV saturation/brightness
  deltas (mean + worst cell); `unavailable` on aspect mismatch, letterbox or composite; `--regions`.
- `jen-composite.mjs` — labelled review image, reference left, render right; no score.
- `jen-contact-sheet.mjs` — candidates at play sizes (`--at 32,64,full`) over dark, light and a
  `--capture`, labelled id + px and each item's intent; `--mode logo` adds 16/24 px. Pick from it.
- `sprite-studio-jobs-collect.mjs` — after a crash, collects accepted image jobs by provider id.
- `jen-make-tileable.mjs` — finish a texture to tile (`--regular` for grids); 3x3 preview + seam.
- `design-sources.mjs` — every source defining a screen.
- Named shots, for before/after judgement: `run-capture.mjs --shot <id> [--tag before]` (Godot,
  `godot-shots.mjs`) and `run-web-capture.mjs --shot <id>` (web, `web-shots.mjs`) re-capture the
  exact frame declared in the game's `shots.json`; compare only PNGs of the same definition (the
  Godot sidecar's `shotHash`).
- `jen-wildcard.mjs` + `jen-inspiration-check.mjs`, `jen-character-sheet.mjs`,
  `blender-sprites.mjs` / `blender-prop.mjs` / `blender-glb.mjs` (rigged GLB inspect + clean),
  `text-overlay.mjs`.
- `unity-art-import.mjs` (Unity import rules for generated art), `jen-import-presets.mjs`.
- `jen-prefab-to-figma.mjs` — deterministic Unity `.prefab` pack → Figma as editable layers, the
  **token-cheap** import path (persona § Figma round-trip).
- UI-template pipeline: `ui-resolve.mjs` / `ui-screen-census.mjs` / `ui-diff-apply.mjs` /
  `ui-spec-scaffold.mjs` / `mockup-parse.mjs`.
- `cost-ledger.mjs`, `notify.mjs`.

**Taste memory runs itself:** a Companion `approve` replays that look on the next generation of the
same asset key.

## Spend and approvals

Generation goes through the studio (`art_generate_image`, or `art-gen.mjs generate`). Quote first
(`art_quote` / `art-gen.mjs quote`). Within the threshold, or within a daily limit the owner set, a
job just runs. Otherwise it answers `needs_confirmation` with an id and the phrase: tell the human
the quote and ask them to type `approve spend <id>` in the chat, or Approve the studio card if they
are in the studio. Never send them to the studio when they are in the terminal. Then retry with
`approval_request` / `--approval-request <id>`. You never approve your own spend (`--approve-usd` is a human terminal's,
hook-denied for you). A changed ref or art direction after the quote is `PLAN_CHANGED` and needs a
new card; never exceed `monthlyBudgetUsd`. You never raise a spend limit yourself (`budget-guard`
denies it; lowering is fine): file `budget.mjs request --<key> <usd|off> --reason "…"` and ask the
artist to approve it (the studio card or Settings page, or typing `approve budget <id>` in the chat)
— `_art-studio.md` § Budget requests.

## Deep-dives

- Mobile game UI pack: `_mobile-ui.md` (foundations + index) → `_mobile-ui-patterns.md` (F2P
  screens) → `_mobile-ui-resources.md` (verified kits, icons, fonts, galleries, guidelines).
- Source selection `_art-direction.md`; assets `_asset-bank.md`; web CC0 `_web-art-sourcing.md`.
- Concepts a real-time game can render, paid 3D sources, optional visual QA: `_art-direction.md`
  § Concepts the game can render.
- Researching another game's look or UI (images of the relevant states, PDF figures, gaps named):
  `_art-direction.md` § Visual references.
- Sprite-frame animation from video `_video-to-frames.md`; seamless coded loops (backgrounds, shape
  animations) `_motion-loops.md`; strength, length and order of effects, flash limits `_game-feel.md`; hand-drawn paper style `_style-hand-drawn-paper.md`.
- Generation `_image-generation.md`; prompt-craft: GPT-Image-2 `_prompting-gpt-image-2.md`, FLUX
  `_prompting-flux.md`, Nano Banana `_prompting-nano-banana.md`.
- Unity/UGUI branch `_unity-ui.md`; visual replies `_companion.md`.
- Ethos `ART_ETHOS.md` (resolved: `.playdreams/var/jen/art-ethos.md` if present).
- Art-code protocol, autonomous scope, proactive touchpoints, source-of-truth →
  `_agent-operating-model.md` (Jen — extended).
