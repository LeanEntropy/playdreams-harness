# Popup Kit — themeable popups for harness Godot games (bl-004)

A **project-agnostic, asset-swappable popup theme skeleton** for Godot 4.6+. Author every popup
once from a shared component skeleton; switch the whole look (green ↔ brown ↔ any skin) by swapping
an asset+palette bundle — **zero per-popup scene/code edits**. Look and behavior are hard-separated:
re-skin a popup without touching its logic; change its logic without touching its look.

This folder is the **harness template of record**. It is staged into every game at
`.playdreams/code-templates/popup_kit/` (a shared helper, exactly like `ScreenManager.gd` /
`TouchInputHelper.gd`) and installed into a game's `res://ui/popup_kit/` by
`install-popup-kit.mjs`. It contains **no game coupling** — no `GameState`, no game paths, no fixed
on-screen pixels. A game supplies only its own skins and concrete popups.

Full design rationale, the Godot theming-propagation correctness notes, and the migration history
live in the source game's `docs/ui/popup-theme-skeleton-design.md` (§6 is the framework/game split).

---

## Framework vs game — the boundary

| FRAMEWORK (this folder — project-agnostic, harness-owned) | GAME-SPECIFIC (stays in the game) |
|---|---|
| `popup_base.tscn` + `popup_base.gd` (the inheritable frame + lifecycle) | which popups exist (`res://scenes/**` inheriting the base) |
| `components/*.tscn` + `*.gd` (rows, toggle, buttons, badge, themed icon) | each popup's **controller** wiring the logical API to the game's autoloads/state |
| `popup_skin.gd` (`PopupSkin` type), `popup_skin_composer.gd`, `skin_manager.gd` (autoload `UISkin`), editor-only `popup_skin_baker.gd`, `popup_binding.gd` | the skin folders `res://ui/skins/<id>/` (PNGs + `skin.spec.json` + generated `skin.tres`) |
| `popup-skin.contract.json` — the frozen slot + role + API contract | `res://ui/skins/skins.json` registry (+ which skin is active / persisted) |
| `popup_layout_profile.gd` — the `PopupLayoutProfile` **schema** (no fixed px) | the concrete `PopupLayoutProfile` `.tres` (e.g. a 720×1280 portrait profile) |
| `validators/` (scene / skin / theme-matrix) | the game's screenshot/pixel review |
| `skins/_template/` — a palette-only starter skin stub + cheat-sheet | — |

The framework never references game state. All popup bindings are injected by **game** controllers
via signals/Callables (see the logical-API contract), which is what lets the identical kit drop into
any Godot game.

### The decoupling contract (how the kit reads no game state)

- `UISkin` (`skin_manager.gd`) loads `res://ui/skins/skins.json`. That registry MAY declare a
  top-level `"default"` skin id, which the kit applies **at boot** (absent / empty → the existing
  look is left untouched).
- The **game** owns which skin is active and persists the player's choice. To honor a persisted or
  runtime selection, the game calls `UISkin.set_active_by_id(<id>)` from **its own** code (e.g. a
  boot script after loading its save). The kit itself never reads a game autoload.
- A fresh harness game therefore gets working, procedurally-styled popups on day 0 (declare a
  `"default"` skin) and never has to touch framework code to add or switch skins.

---

## Folder layout (installed at `res://ui/popup_kit/`)

```
ui/popup_kit/
  popup_base.tscn  popup_base.gd          the one inheritable frame (scrim/header/title/close/footer)
  components/                             row_nav, row_toggle, row_status, toggle_switch, cta_button,
                                          secondary_button, offer_button, nav_button, badge,
                                          content_card, themed_icon  (real .tscn + presentation .gd)
  popup_skin.gd                           the PopupSkin custom Resource (typed slot + palette fields)
  popup_skin_composer.gd                  PopupSkin -> composed Theme (pure, runtime)
  popup_skin_contract.gd                  parses popup-skin.contract.json into typed accessors
  popup_skin_baker.gd                     EDITOR-ONLY: bakes a skin -> theme.gen.tres (never at runtime)
  skin_manager.gd                         autoload "UISkin": registry + active-skin service
  popup_binding.gd                        optional non-visual toggle/row <-> game-getter/setter helper
  popup_layout_profile.gd                 PopupLayoutProfile schema (metrics live in a game .tres)
  popup-skin.contract.json                the frozen cross-project contract (slots, draw modes, API)
  validators/                             popup_scene_validator, popup_skin_validator, popup_theme_validator
  examples/probe_popup.tscn + .gd         a minimal inherited-scene example (used by the kit tests)
  skins/_template/                        starter skin stub (copy out to res://ui/skins/<id>/)
```

The game keeps its skins **outside** the kit:

```
res://ui/skins/
  skins.json            { "default": "<id>", "profile": "res://.../profile.tres", "skins": [ {id,title,path}, ... ] }
  <id>/  skin.spec.json  skin.tres  [*.png]
```

---

## The contract (slot / role / API)

`popup-skin.contract.json` (schema `playdreams.popup-skin.contract.v2`) is the frozen interface all
three layers share, so composer and validators can never drift:

- **Slots** — the texture/procedural slots (`popup_frame`, `header_bar`, `footer_bar`, `close_disc`,
  `nav_disc`, `primary_pill`, `secondary_pill`, `offer_pill`, `card_bg`, `row_bg`,
  `toggle_track_on/off`, `toggle_knob`, `badge_disc`) with per-slot **base size**, **draw mode**
  (nine-slice / h-pill / disc), axis-stretch, draw-center, default nine-slice **margins**, and
  **expand** (baked-shadow) margins.
- **State matrix** — every interactive `Popup*` type is stamped with the full Godot state set
  (`normal`, `hover`, `pressed`, `hover_pressed`, `disabled`, `focus`); the composed theme is
  **self-contained** and contains **only `Popup*` types** (never base `Control`/`Button`/`Label`), so
  non-popup controls inside a popup still fall through to the project theme.
- **API** — per component, the logical API the popup controller binds to by scene-unique `%role`
  name: *commands down* (methods / `@export` props) and *signals up*. The visual realization is
  private. Example: `ToggleSwitch` exposes `set_state(on, animate)` + `toggled(on)`; a controller
  seeds it and reacts to its signal — it never touches styleboxes.

Look → color/texture split (from the contract's `textPolicy`): frames/discs/pills/rows/cards/toggle
art are **textures**; scrim/title/body/button/icon/glyph/owned are **palette colors**; titles,
labels, ✕, ›, counts, "Owned" stay **text/glyphs drawn on top** — never baked into a PNG.

Fallback precedence per slot: **explicit skin texture → procedural `StyleBoxFlat` from THIS skin's
palette → framework emergency box.** A skin is never filled from another skin's art.

---

## Adopt the kit in a NEW harness game

1. **Install the framework** (drops the tree into `res://ui/popup_kit/` and registers the autoload):

   ```
   node .playdreams/scripts/install-popup-kit.mjs
   ```

   (Resolves the game dir from `.playdreams/config.json` `gameDir`; override with `--game-dir <d>`,
   preview with `--dry-run`, re-copy the framework with `--force`.) This adds
   `UISkin="*res://ui/popup_kit/skin_manager.gd"` to `project.godot` `[autoload]` idempotently.

2. **Register skins.** Create `res://ui/skins/skins.json`:

   ```json
   {
     "default": "starter",
     "profile": "res://ui/skins/popup_layout.tres",
     "skins": [ { "id": "starter", "title": "Starter", "path": "res://ui/skins/starter/skin.tres" } ]
   }
   ```

   - `default` (optional) — the skin id `UISkin` applies at boot.
   - `profile` (optional) — a `PopupLayoutProfile` `.tres` carrying this game's on-screen metrics
     (max-width ratio + cap, header/row/CTA heights, type scale). The framework ships no fixed px.

3. **Add a skin.** Copy `res://ui/popup_kit/skins/_template/` → `res://ui/skins/<id>/`, edit
   `skin.spec.json` (palette + optional `textures`), then generate the resource:

   ```
   node .playdreams/scripts/emit-popup-skin.mjs --skin <id>
   ```

   Palette-only skins render immediately via the procedural fallback; add nine-slice PNGs later by
   filling `textures`.

4. **Author a popup.** In the editor: **New Inherited Scene** from
   `res://ui/popup_kit/popup_base.tscn`; fill `%Content` by instancing components; attach a
   behavior-only controller `extends PopupBase` that binds through the components' logical API by
   `%role` name. Never write a color/texture/stylebox in a popup scene or controller.

5. **Persist / switch the skin (game-side, optional).** From your own boot or options code:

   ```gdscript
   UISkin.set_active_by_id(my_saved_skin_id)   # honor a persisted choice, or switch at runtime
   ```

6. **Verify.** `validate` → `boot-smoke` → capture. The kit's validators assert: the composed theme
   is self-contained (`Popup*`-only, full state matrix); each skin has its required slots; each popup
   scene has its `%role` nodes, the right controller class, and **no committed root `theme`** (a
   committed local theme would freeze that popup on one skin and block swapping).

---

## Notes

- **Editor-only baking.** `PopupSkinBaker` writes `theme.gen.tres` for in-editor preview; it is
  guarded by `Engine.is_editor_hint()` and never runs in an exported game (res:// is read-only). The
  runtime composes in memory.
- **This is a shared helper, not a game template.** Unlike the hosted genre game templates (which are
  pruned from a project on update), `popup_kit/` is meant to be present in every harness game — it is
  copied in wholesale by `install-into.mjs` and preserved on update.
- **Unity later.** The contract JSON is the canonical cross-engine interface (`PopupSkin` →
  ScriptableObject, composed Theme → sprite-swapped prefab variants). Out of scope here.
