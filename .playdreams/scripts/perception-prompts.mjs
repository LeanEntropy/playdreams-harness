// Nano Banana 3 perception prompts: the RGB contract each extraction mode asks the model to paint.
//
// Portions adapted from google-gemini/cookbook quickstarts/Promptable_visual_perception.ipynb
// @ c065aec9cf13abd603b2208d3f3f2ed590446c3e. Copyright 2026 Google LLC. Licensed under the Apache
// License, Version 2.0 (LICENSES/google-gemini-cookbook.txt).
// Modified by PlayDreams, 2026: ported from Python to JavaScript; the prompt strings are the
// cookbook's single-line (_clean_prompt) form, unchanged; only the referring, Color JSON, depth
// (default_calibrated) and normals (structural_9_anchor, anti_wall_drift) presets and their
// steering suffixes are kept; one steering suffix per prompt, chosen from a closed enum.
// Pure: no I/O. PROMPT_VERSION joins every plan digest, so a wording change re-quotes.

export const PROMPT_VERSION = 1;

/** The referring-segmentation prompt (binary white-on-black mask) for a text target. */
export function referringPrompt(description) {
  const text = String(description).trim();
  return `[TASK: REFERRING_SEGMENTATION] Generate an image of the segmentation mask where only the exact object(s) or region described as "${text}" are filled with solid white and the rest of the image is filled with solid black.`;
}

const hex = ([r, g, b]) =>
  `#${[r, g, b].map((v) => v.toString(16).toUpperCase().padStart(2, "0")).join("")}`;

/** k maximally separated non-black colours by grid farthest-point sampling (cookbook parity). */
export function distinctColors(k) {
  if (k <= 0) return [];
  let s = 2;
  while (s ** 3 - 1 < k) s += 1;
  const vals = Array.from({ length: s }, (_, i) => Math.round((i * 255) / (s - 1)));
  const cands = [];
  for (const r of vals)
    for (const g of vals) for (const b of vals) if (r || g || b) cands.push([r, g, b]);
  const sq = (c) => c[0] ** 2 + c[1] ** 2 + c[2] ** 2;
  const dist = (a, b) => Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
  const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  if (k >= cands.length) return cands.sort((a, b) => sq(b) - sq(a) || cmp(a, b)).slice(0, k);
  const first = [255, 0, 0];
  const selected = [first];
  const minDist = new Map();
  for (const c of cands)
    if (cmp(c, first) !== 0) minDist.set(c, Math.min(dist(c, first), Math.sqrt(sq(c))));
  while (selected.length < k) {
    let best = null;
    for (const [c, d] of minDist) {
      if (!best) {
        best = c;
        continue;
      }
      const bd = minDist.get(best);
      if (d > bd || (d === bd && (sq(c) > sq(best) || (sq(c) === sq(best) && cmp(c, best) > 0))))
        best = c;
    }
    selected.push(best);
    minDist.delete(best);
    for (const [c, d] of minDist) {
      const nd = dist(c, best);
      if (nd < d) minDist.set(c, nd);
    }
  }
  return selected;
}

/**
 * The box/point Color JSON prompt and its legend. `targets` = [{label, box_2d?, point?}] in the
 * PREPARED canvas's 0-1000 space ([ymin, xmin, ymax, xmax] / [y, x]). Python json.dumps spacing.
 */
export function colorJsonPrompt(targets) {
  if (!targets.length) throw new Error("targets must contain at least one box or point.");
  const colors = distinctColors(targets.length);
  const dumps = (o) =>
    `{${Object.entries(o)
      .map(([k, v]) => `"${k}": ${Array.isArray(v) ? `[${v.join(", ")}]` : JSON.stringify(v)}`)
      .join(", ")}}`;
  const legend = [];
  const spec = targets.map((t, i) => {
    const item = { label: t.label };
    if (t.box_2d) item.box_2d = t.box_2d;
    if (t.point) item.point = t.point;
    item.mask_hex_color = hex(colors[i]);
    legend.push({
      label: t.label,
      color: colors[i],
      ...(t.box_2d ? { box_2d: t.box_2d } : {}),
      ...(t.point ? { point: t.point } : {}),
    });
    return dumps(item);
  });
  spec.push(dumps({ label: "segmentation background", mask_hex_color: "#000000" }));
  const json = `[\n  ${spec.join(",\n  ")}\n]`;
  const prompt = `[TASK: INSTANCE_SEGMENTATION] Generate an image of the flat, solid-color segmentation mask for the objects listed below (coordinates are 0-1000 with y vertical 0=top and x horizontal 0=left; "point": [y, x], "box_2d": [ymin, xmin, ymax, xmax]). Fill only the single target instance at each point or box with its exact solid mask_hex_color, and fill everything else with solid black (#000000):\n\`\`\`json\n${json}\n\`\`\``;
  return { prompt, legend };
}

const DEPTH_DEFAULT =
  "[TASK: MONOCULAR_METRIC_DEPTH] Produce a metric depth visualization for this image using strictly this continuous rainbow color gradient in meters (do not use any other colormap): black at 0m, dark red at 0.38m, red at 0.80m, orange at 1.28m, yellow at 1.83m, yellow-green at 2.47m, green at 3.23m, aquamarine at 4.14m, cyan at 5.28m, sky blue at 6.73m, blue at 8.71m, violet at 11.6m, magenta at 16.5m, pink at 27.4m, pale pink at 50m, and white at infinity. Along receding ground planes, start at the true physical distance of the bottom image border (~1m on close-ups, ~2m in rooms, ~5-7m cyan/sky blue in street scenes) and blend smoothly without original colors, textures, or shadows.";

export const DEPTH_STEERING = Object.freeze({
  "glass-see-through":
    "In the case of transparent surfaces (e.g. glass, window), ignore them. Predict the depth of the scene visible through these transparent objects.",
  "glass-first-surface":
    "In the case of transparent surfaces (e.g. glass, window), you will predict the depth of the first surface, even if it is transparent.",
  "painting-flat": "Consider the painting as a flat surface.",
  "painting-3d-scene":
    "You will not consider the painting as a flat surface, estimate the depth of the scene represented in the painting.",
});

const NORMALS_LEGEND =
  "[TASK: SURFACE_NORMAL_ESTIMATION] Generate a camera-space 3D surface normal map aligned 1:1 with every pixel of this image (+x right, +y up, +z toward viewer; R = (1 - nx)/2 * 255, G = (1 + ny)/2 * 255, B = (1 + nz)/2 * 255): camera-facing (+Z) is light blue (128, 128, 255), left-facing (-X) is pinkish red (255, 128, 128), right-facing (+X) is teal (0, 128, 128), upward-facing (+Y) is light green (128, 255, 128), downward-facing (-Y) is purple (128, 0, 128), tilted up+camera is pale cyan (128, 218, 218), tilted down+camera is indigo-violet (128, 37, 218), tilted left+camera is orchid pink (218, 128, 218), and tilted right+camera is medium blue (37, 128, 218).";
export const NORMALS_PRESETS = Object.freeze({
  structural: `${NORMALS_LEGEND} Preserve flat planes, smooth curved surfaces, thin structures, and sharp orientation boundaries while stripping away all lighting, shadows, and textures.`,
  "anti-wall-drift": `${NORMALS_LEGEND} Surfaces facing directly toward the camera (+Z) must be solid, uniform light blue (128, 128, 255), not pink, purple, violet, or magenta. Strip away all lighting, shadows, and textures.`,
});

export const NORMALS_STEERING = Object.freeze({
  "mirror-first-surface":
    "In the case of reflective surfaces (e.g. mirror, water surface), you will predict the surface normals of the first surface, even if it is reflective.",
  "mirror-reflection":
    "In the case of reflections (e.g. through a mirror), you will not predict the surface normal of the mirror surface. You will instead estimate the surface normals of the object through the mirror.",
  "remove-occluder":
    "I want to visualize the surface normals as if the closest {occluder} to us had disappeared. Consider it transparent for this task. Predict the normals of the surfaces behind it.",
  "photo-depicted-3d":
    "Ignore the physical damage, cracks, creases, and flat paper surface of the photograph, and instead predict the surface normals of the 3D scene depicted inside the photograph.",
  "photo-physical-print":
    "Predict the surface normals of the physical surface of the photograph itself (a flat paper surface with the raised and recessed damaged cracks and creases), not the 3D scene depicted inside the photograph.",
});

const join = (base, suffix) => `${base} ${suffix ?? ""}`.trim();

/** The depth prompt, with an optional steering suffix (a DEPTH_STEERING key). */
export function depthPrompt(steer) {
  if (steer && !DEPTH_STEERING[steer]) throw new Error(`unknown depth steering "${steer}"`);
  return join(DEPTH_DEFAULT, steer ? DEPTH_STEERING[steer] : "");
}

/** The normals prompt: a preset plus an optional steering suffix ({occluder} filled in). */
export function normalsPrompt(steer, { preset = "structural", occluder = "object" } = {}) {
  if (!NORMALS_PRESETS[preset]) throw new Error(`unknown normals preset "${preset}"`);
  if (steer && !NORMALS_STEERING[steer]) throw new Error(`unknown normals steering "${steer}"`);
  const suffix = steer ? NORMALS_STEERING[steer].replace("{occluder}", () => occluder) : "";
  return join(NORMALS_PRESETS[preset], suffix);
}
