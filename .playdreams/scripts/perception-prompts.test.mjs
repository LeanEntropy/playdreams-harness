// Nano Banana 3 perception prompts: the cookbook strings verbatim, the Color JSON spec order, the
// legend colours, and no art-direction text in any template.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  colorJsonPrompt,
  DEPTH_STEERING,
  depthPrompt,
  distinctColors,
  NORMALS_STEERING,
  normalsPrompt,
  referringPrompt,
} from "./perception-prompts.mjs";

test("referring prompt: the cookbook sentence with the description quoted and trimmed", () => {
  assert.equal(
    referringPrompt("  the gem "),
    '[TASK: REFERRING_SEGMENTATION] Generate an image of the segmentation mask where only the exact object(s) or region described as "the gem" are filled with solid white and the rest of the image is filled with solid black.',
  );
});

test("Color JSON: [y, x] points, [ymin, xmin, ymax, xmax] boxes, a trailing black entry", () => {
  const { prompt, legend } = colorJsonPrompt([
    { label: "gem-a", box_2d: [10, 20, 30, 40] },
    { label: "gem-b", point: [500, 600] },
  ]);
  assert.ok(prompt.startsWith("[TASK: INSTANCE_SEGMENTATION] Generate an image of the flat,"));
  assert.ok(prompt.includes('"point": [y, x], "box_2d": [ymin, xmin, ymax, xmax]'));
  assert.ok(prompt.includes("fill everything else with solid black (#000000):\n```json\n[\n  "));
  assert.ok(
    prompt.includes(
      '{"label": "gem-a", "box_2d": [10, 20, 30, 40], "mask_hex_color": "#FF0000"},\n  {"label": "gem-b", "point": [500, 600], "mask_hex_color": ',
    ),
  );
  assert.ok(
    prompt.endsWith('{"label": "segmentation background", "mask_hex_color": "#000000"}\n]\n```'),
  );
  assert.deepEqual(legend[0].color, [255, 0, 0]);
  assert.deepEqual(legend[0].box_2d, [10, 20, 30, 40]);
  assert.deepEqual(legend[1].point, [500, 600]);
  assert.throws(() => colorJsonPrompt([]), /at least one/);
});

test("distinctColors: red first (farthest-point), never black, distinct, k = 1..12", () => {
  for (let k = 1; k <= 12; k++) {
    const c = distinctColors(k);
    assert.equal(c.length, k);
    // k equal to a whole grid (7 = 2^3 - 1) takes every candidate, brightest first (cookbook parity)
    if (k !== 7) assert.deepEqual(c[0], [255, 0, 0]);
    assert.ok(
      c.every(([r, g, b]) => r || g || b),
      "never black",
    );
    assert.equal(new Set(c.map((x) => x.join())).size, k, "distinct");
    assert.deepEqual(distinctColors(k), c, "deterministic");
    if (k <= 7)
      assert.ok(
        c.flat().every((v) => v === 0 || v === 255),
        "a 2-level grid up to 7",
      );
  }
  assert.deepEqual(distinctColors(0), []);
});

test("depth and normals: cookbook presets, one steering suffix joined by a space", () => {
  const d = depthPrompt();
  assert.ok(d.startsWith("[TASK: MONOCULAR_METRIC_DEPTH] Produce a metric depth visualization"));
  assert.ok(
    d.includes("magenta at 16.5m, pink at 27.4m, pale pink at 50m, and white at infinity."),
  );
  assert.ok(d.endsWith("without original colors, textures, or shadows."));
  assert.equal(depthPrompt("painting-flat"), `${d} Consider the painting as a flat surface.`);
  assert.throws(() => depthPrompt("nope"), /unknown depth steering/);
  const n = normalsPrompt();
  assert.ok(n.startsWith("[TASK: SURFACE_NORMAL_ESTIMATION] Generate a camera-space 3D"));
  assert.ok(n.includes("R = (1 - nx)/2 * 255, G = (1 + ny)/2 * 255, B = (1 + nz)/2 * 255"));
  assert.ok(n.endsWith("while stripping away all lighting, shadows, and textures."));
  assert.ok(normalsPrompt("remove-occluder").includes("the closest object to us had disappeared"));
  assert.ok(
    normalsPrompt(undefined, { preset: "anti-wall-drift" }).includes(
      "must be solid, uniform light blue",
    ),
  );
  assert.throws(() => normalsPrompt("nope"), /unknown normals steering/);
  assert.deepEqual(Object.keys(DEPTH_STEERING).length, 4);
  assert.deepEqual(Object.keys(NORMALS_STEERING).length, 5);
});

test("no template carries art direction, a recipe, taste or a key colour", () => {
  const all = [
    referringPrompt("x"),
    colorJsonPrompt([{ label: "a", point: [1, 2] }]).prompt,
    depthPrompt(),
    normalsPrompt(),
  ];
  for (const p of all) assert.doesNotMatch(p, /art direction|style:|palette|taste|#FF00FF|chroma/i);
});
