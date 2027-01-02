# Style recipe — hand-drawn paper (Jen, load on demand)

A game that looks drawn in ballpoint or pencil on a notebook page: wobbling ink lines, paper grain,
a few ink colours, hand-lettered UI, doodles in the margins. Ideas only — build from the harness's
own pipelines, never from another game's code or art.

## When to propose it

Cozy, casual, board, card and puzzle games; anything the user calls "sketchbook", "doodle",
"notebook" or "hand-drawn". It suits slow, readable play. Avoid it for fast action, where line boil
reads as noise, and for dense HUDs. Offer it as one direction among the `inspiration` set, never as
the default.

## The six parts

1. **Characters as generated frame sets.** Make the master drawing through the normal paths:
   `jen-generate.mjs` (a still per pose), Art Studio or a user clip through `_video-to-frames.md`
   (a cycle), `character-identity` for anything recurring. Prompt for line art on white: one ink
   colour, no shading fills, no gradients. Each still, cycle and scene is its own review scope
   (ART_ETHOS § Review scopes).
2. **Line boil.** Outlines re-drawn slightly differently each tick, at **8–12 fps**, independent of
   the game's frame rate. Two ways:
   - **Drawn:** 2–3 alternate drawings per pose, cycled. Best quality; costs frames. Generate the
     alternates from the same master (same pose, same seed family) so only the line wobbles.
   - **Shader:** one drawing, outline pixels displaced by a small noise offset that steps (not
     slides) at 8–12 fps. Cheap; works on any sprite or UI. Keep the offset to 1–2 px at display
     size.
   Use drawn boil for heroes, shader boil for everything else.
3. **Paper grain.** A tiling paper texture (grain, faint fibres, optional ruled lines) multiplied
   over the whole frame, plus a light vignette. `procedural-bake` or a CC0 scan; keep it low
   contrast so it never fights readability.
4. **Ink palette.** 2–4 ink colours (blue ballpoint, black, red correction pen, maybe a highlighter)
   on off-white paper. Every colour in `art-direction.json` must be one of these; state is shown by
   ink colour and line weight, not new hues.
5. **Hand-lettered type.** A handwriting or marker font for all UI text (check the licence;
   `_mobile-ui-resources.md` lists sources), keeping body text legible at mobile size. Buttons are
   drawn boxes or circled words, boiling like everything else.
6. **Margin doodles as idle animation.** Small ambient doodles (a spiral, a star, a stick figure)
   in unused space that slowly draw themselves, boil, or get scribbled over. They are the idle
   layer: low priority, never near the play area, paused under heavy action.

## Engine pointers

- **Godot:** drawn boil = `AnimatedSprite2D` with the alternates as frames at 8–12 fps; shader boil
  = a `canvas_item` shader on the CanvasItem (or a parent `CanvasGroup`) offsetting `UV` by stepped
  noise (`floor(TIME * fps)`). Paper = a full-screen `ColorRect` with a multiply shader on a
  `CanvasLayer`. → `godot/_godot-shader-specialist.md`, `godot/_godot-vfx-effects.md`.
- **Unity:** drawn boil = sprite frames via the video-to-frames Unity branch (atlas + clip);
  shader boil = a Shader Graph material on the `SpriteRenderer` (UI: a UI-compatible material on
  `Image`) with stepped-time noise on UV. Paper = a full-screen overlay or URP renderer feature.
  → `unity/_unity-shader-guide.md`, `unity/_unity-ui.md`.
- **Web (Phaser 4):** drawn boil = a sprite animation at 8–12 fps; shader boil = a fragment-shader
  filter on the sprite or camera. **three.js:** a `ShaderMaterial` on the sprite/plane quads,
  paper as a full-screen pass. → `web/_phaser-engineering.md`, `web/_threejs-engineering.md`.

Paths under `.playdreams/engines/<engine>/agent-extensions/`.

## Checks

- Boil rate is fixed at 8–12 fps whatever the frame rate; a smooth slide means the time isn't stepped.
- Boil never moves contact points: feet stay on the ground line, held objects stay in the hand.
- The palette check passes with only the declared inks; paper grain never drops text contrast below
  the mobile bar (`mobile-ui-check.mjs`).
