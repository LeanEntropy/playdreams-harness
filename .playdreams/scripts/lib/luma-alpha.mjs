// Alpha from luminance, for monochrome effects drawn white/light on PURE BLACK (glows, sparks,
// smoke, flashes): the effect's brightness becomes its opacity and the colour is unpremultiplied,
// so the cut-out composites back to the original over black and stays soft over anything else.
//
// ASSUMPTIONS, stated because the result is only right under them:
//   - Colour space: the PNG's 8-bit sRGB-ENCODED values, used as they are (no linearisation).
//     That matches a default 2D pipeline that blends sRGB textures in encoded space (Godot 2D
//     without HDR 2D, Unity's gamma 2D, the browser canvas). A linear-space blend will read the
//     soft tail a little stronger.
//   - Luminance measure: alpha = max(R, G, B) (HSV value). For a white/grey effect it equals the
//     luminance exactly; for a tinted effect it is the one choice whose unpremultiplied colour
//     (rgb / alpha) never clips above 255, so nothing is lost.
//   - Blend: the output is STRAIGHT alpha for the NORMAL (source-over) blend mode, and over black
//     it reproduces the source exactly (colour * alpha = rgb). For an ADDITIVE blend, use the
//     source image itself (black adds nothing): no alpha is needed and this pass is not wanted.
//   - Source alpha is respected (multiplied in); values at or below `floor` (compression noise in
//     the black) become fully transparent.

/** RGBA in, a NEW RGBA buffer out. o = { floor = 2 } (0..255). */
export function alphaFromLuma(rgba, width, height, { floor = 2 } = {}) {
  const out = Buffer.alloc(width * height * 4);
  for (let p = 0; p < width * height; p++) {
    const i = p * 4;
    const v = Math.max(rgba[i], rgba[i + 1], rgba[i + 2]);
    const a = v <= floor ? 0 : Math.round((v * rgba[i + 3]) / 255);
    if (a === 0) continue;
    for (let c = 0; c < 3; c++) out[i + c] = Math.min(255, Math.round((rgba[i + c] * 255) / v));
    out[i + 3] = a;
  }
  return out;
}
