---
name: text-overlay
description: Render text that must be letter-perfect (store cards, CTA and price cards, localized or legal lines, nameplates, UI text over art) as a transparent PNG from a JSON payload, instead of letting an image model paint it. Run whenever exact wording has to sit on generated or captured art.
---
<!-- GENERATED from .playdreams/skills/text-overlay/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Text Overlay

Image models drift on type. Text that must be exact is rendered deterministically and composited
over the art. One JSON payload describes one overlay; the PNG embeds its payload, so a variant is
an edit to `variables`, never a new template.

## Flow

1. **Write the payload.** Text layer: `text_template`, one font source (`font_family` a Google
   Fonts name, `font_url` https, or `font_path` a local .ttf/.otf/.woff/.woff2), `size`, `color`,
   `align`, one `bbox`, and `canvas_width`/`canvas_height` at the DESTINATION size. Rich layer:
   `html_template` + `css` for gradients, `-webkit-text-stroke`, shadows and card layouts;
   `device_scale_factor: 2` for retina-sharp cards. Every changeable string goes in `variables`.
2. **Render:** `node .playdreams/scripts/text-overlay.mjs --payload card.json --out card.png`.
   Exit 0 pass; 1 fail (invalid payload, missing variable, text cannot fit, nothing painted);
   2 no headless browser (install Chrome or Edge, or set `HARNESS_CHROME_BIN`). No browser means
   no overlay: there is no plain-text fallback.
3. **Check once:** read the PNG at destination size. Glyphs verbatim, box placement right,
   background transparent.
4. **Composite** in the engine or the store pipeline (`marketing-shots.mjs`), 1:1, never scaled.
5. **Reproduce:** `text-overlay.mjs --read card.png` prints the payload; the French card is the
   same payload with one `value` edited.

## Rules

- A top-level `{{var}}` with no variable fails the render. In text layers `{{var}}` is inserted as
  plain text; in rich layers `{{var}}` is HTML-escaped and `{{{var}}}` is raw markup.
- `overflow: "shrink"` fits the text to the box or fails loudly; `wrap` lets text spill below the
  box; `clip` cuts at the box. Use `shrink` whenever the box is binding.
- Keep pages self-contained: inline images and fonts as `data:` URIs (Google Fonts excepted). Any
  other remote URL prints a warning and makes the render depend on the network.
- Brief the plate with the overlay's zone kept plain and text-free.
- The face carries meaning: heavy condensed sans for hooks, prices and CTAs; light sans for legal
  lines and nameplates; serif for editorial weight; rounded for friendly. One family per card;
  hierarchy by weight and size.

Ported from scenario-labs/skills `skills/scenario-text-overlay` (MIT, (c) 2026 Scenario).
