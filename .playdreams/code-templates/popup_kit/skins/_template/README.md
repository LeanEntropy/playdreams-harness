# Skin authoring — starter stub

Copy this whole folder to `res://ui/skins/<your-id>/`, then edit `skin.spec.json` and generate the
resource:

```
node .playdreams/scripts/emit-popup-skin.mjs --skin <your-id>
```

Finally register it in `res://ui/skins/skins.json` (add `{ "id", "title", "path" }`, and set
`"default"` if this is the boot skin).

## What to fill in `skin.spec.json`

- **`palette`** — the values that stay COLOR: `scrim_color`, `title_color` (+ outline),
  `body_text_color`, `subtext_color`, `button_text_color` (+ outline), `icon_tint`, `glyph_tint`,
  `owned_color`. Formats: `#rrggbb`, `#rrggbbaa`, `#rrggbb@<alpha>` (hand-tuned alpha), or
  `$token` (resolved from `docs/ui/tokens.json`).
- **`slots`** — the per-slot procedural surface. `surface`/`border` colors + `borderW` `[l,t,r,b]` +
  `radius` `[tl,tr,br,bl]`. Geometry defaults come from `../../popup-skin.contract.json`; override a
  slot only when your look needs different corners/borders.
- **`textures`** — leave `{}` for a palette-only (procedural) skin. To go image-based, add
  `"<slot>": "res://ui/skins/<id>/<slot>.png"` and paint the PNG at the slot's base size + nine-slice
  margins from the contract (ornament in the fixed corners, uniform stretch zones, baked shadow in
  the transparent margin — no baked icons).
- **`fonts`** / **`icons`** — optional res:// overrides (`display`/`body` fonts; role → icon PNG).
  Empty `{}` uses the project/theme defaults + the kit's fallback glyphs.

Contrast is a hard constraint for seniors-first games — review each skin's text/outline legibility
before shipping it as selectable.

Slot set: `popup_frame`, `header_bar`, `footer_bar`, `close_disc`, `nav_disc`, `primary_pill`,
`secondary_pill`, `offer_pill`, `card_bg`, `row_bg`, `toggle_track_on`, `toggle_track_off`,
`toggle_knob`, `badge_disc`.
