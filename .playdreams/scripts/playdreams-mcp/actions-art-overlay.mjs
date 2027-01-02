// art_test_overlay (Phase 3): composite art onto an EXISTING run-capture PNG, named by repo-relative
// path, to judge it in the game's frame. Nothing is spawned: run-capture.mjs makes the capture, this
// only reads it. x / y / scale are in game (viewport) units; the capture's recorded viewport (the
// <label>.rects.json sidecar's canvasScale, which every capture runner writes) maps them to capture
// pixels, else a `viewport` argument, else 1:1 (reported as such). Art that the capture's edge clips
// fails. The composite is a new PNG under .playdreams/var/screenshots/studio/; the capture is untouched.
import { readFileSync } from "node:fs";
import { rectsPathFor } from "../lib/capture-rects.mjs";
import { encodePng } from "../png-codec.mjs";
import { verdict } from "../verdict.mjs";
import { fail, IMAGE_PROPS, loadImage, repoOf } from "./art-test-input.mjs";
import { writeShot } from "./capture-store.mjs";
import { untrusted } from "./untrusted.mjs";

const pos = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;
const closed = (properties, required = []) => ({
  type: "object",
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});

/** The capture's game→pixel scale: recorded (sidecar), argument (viewport), or none (1:1). */
export function captureScale(captureAbs, image, viewport) {
  try {
    const doc = JSON.parse(readFileSync(rectsPathFor(captureAbs), "utf8"));
    const s = doc?.canvasScale;
    if (pos(s?.x) && pos(s?.y)) return { x: s.x, y: s.y, source: "recorded" };
  } catch {}
  if (viewport)
    return {
      x: image.width / viewport.width,
      y: image.height / viewport.height,
      source: "argument",
    };
  return { x: 1, y: 1, source: "none" };
}

/** Nearest-neighbour `art` over a copy of `base` at box {x,y,width,height}, alpha "over". */
export function composite(base, art, box) {
  const out = { width: base.width, height: base.height, data: Uint8Array.from(base.data) };
  for (let dy = 0; dy < box.height; dy++) {
    const ty = box.y + dy;
    if (ty < 0 || ty >= base.height) continue;
    const sy = Math.min(art.height - 1, Math.floor((dy * art.height) / box.height));
    for (let dx = 0; dx < box.width; dx++) {
      const tx = box.x + dx;
      if (tx < 0 || tx >= base.width) continue;
      const sx = Math.min(art.width - 1, Math.floor((dx * art.width) / box.width));
      const s = (sy * art.width + sx) * 4;
      const t = (ty * base.width + tx) * 4;
      const a = art.data[s + 3] / 255;
      for (let c = 0; c < 3; c++)
        out.data[t + c] = Math.round(art.data[s + c] * a + out.data[t + c] * (1 - a));
      out.data[t + 3] = Math.round(255 * (a + (out.data[t + 3] / 255) * (1 - a)));
    }
  }
  return out;
}

export const ART_OVERLAY_ACTIONS = [
  {
    name: "art_test_overlay",
    scope: "read",
    kind: "domain",
    paid: false,
    destructive: false,
    button: false,
    description:
      "Composite art (artId or path) onto an existing game capture PNG (capture, a repo-relative path from run-capture.mjs) at x, y in game units, scaled by scale. The capture's recorded viewport maps game units to pixels (else the viewport argument, else 1:1). Fails when the capture's edge clips the art. Returns the composite PNG path; the capture is not changed.",
    schema: closed({
      ...IMAGE_PROPS,
      capture: { type: "string", maxLength: 400, description: "repo-relative capture PNG" },
      x: { type: "number", minimum: -100000, maximum: 100000, default: 0 },
      y: { type: "number", minimum: -100000, maximum: 100000, default: 0 },
      scale: { type: "number", minimum: 0.01, maximum: 64, default: 1 },
      viewport: closed(
        {
          width: { type: "integer", minimum: 1, maximum: 16384 },
          height: { type: "integer", minimum: 1, maximum: 16384 },
        },
        ["width", "height"],
      ),
    }),
    handler: (args, deps) => {
      const repoRoot = repoOf(deps);
      if (typeof args.capture !== "string") throw fail(400, "BAD_ARGS", "capture is required");
      const art = loadImage(repoRoot, { artId: args.artId, path: args.path });
      const cap = loadImage(repoRoot, { path: args.capture });
      const scale = captureScale(cap.abs, cap.img, args.viewport);
      const box = {
        x: Math.round(args.x * scale.x),
        y: Math.round(args.y * scale.y),
        width: Math.max(1, Math.round(art.img.width * args.scale * scale.x)),
        height: Math.max(1, Math.round(art.img.height * args.scale * scale.y)),
      };
      const out = writeShot(repoRoot, "overlay", encodePng(composite(cap.img, art.img, box)));
      const inside =
        box.x >= 0 &&
        box.y >= 0 &&
        box.x + box.width <= cap.img.width &&
        box.y + box.height <= cap.img.height;
      const said = `art at ${box.x},${box.y} ${box.width}x${box.height} on a ${cap.img.width}x${cap.img.height} capture`;
      const v = inside
        ? verdict({ status: "pass", checked: 1, of: 1, unit: "placement(s)", detail: said })
        : verdict({
            status: "fail",
            checked: 1,
            of: 1,
            unit: "placement(s)",
            reason: `${said}: clipped by the capture's edge`,
          });
      return {
        verdict: v,
        pngPath: out.pngPath,
        box,
        scale,
        ...untrusted({ art: art.rel, capture: cap.rel }),
      };
    },
  },
];
