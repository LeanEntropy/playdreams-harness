// Fixtures for the perception suites: a MOCK generator CLI that answers a --perception request the
// way a perfect model would (no provider, no spend): a white mask over the source's alpha, legend
// colours inside each box / around each point, flat camera-facing normals, or a near-to-far depth
// ramp, painted on the prepared raster the transform names.
import { readFileSync, writeFileSync } from "node:fs";
import { prepareInput, toSource } from "../perception-geometry.mjs";
import { decodePng, encodePng } from "../png-codec.mjs";

const flagOf = (argv, f) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);

/** A gem-like source: an opaque disc on transparency, `w`x`h`. */
export function gemPng(w = 48, h = 40, cx = w / 2, cy = h / 2, r = Math.min(w, h) / 3) {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const inside = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r;
      data.set([30 + x, 80, 200 - y, inside ? 255 : 0], (y * w + x) * 4);
    }
  return encodePng({ width: w, height: h, data });
}

function paint(req) {
  const t = req.transform;
  const src = decodePng(readFileSync(req.sourcePath));
  const { w: PW, h: PH } = t.prepared;
  const data = Buffer.alloc(PW * PH * 4);
  const alpha = req.mode === "mask" && !req.targets ? prepareInput(t, src).alpha : null;
  for (let Y = 0; Y < PH; Y++)
    for (let X = 0; X < PW; X++) {
      const [x, y] = toSource(t, X + 0.5, Y + 0.5);
      let rgb = [0, 0, 0];
      if (req.mode === "normals") rgb = [128, 128, 255];
      else if (req.mode === "depth") rgb = [255, Math.round((255 * Y) / (PH - 1)), 0];
      else if (alpha) rgb = alpha[Y * PW + X] > 0.5 ? [255, 255, 255] : [0, 0, 0];
      else
        req.targets.forEach((tg, k) => {
          const b = tg.box;
          const p = tg.point;
          const hit = b
            ? x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h
            : Math.hypot(x - p.x - 0.5, y - p.y - 0.5) <= 4;
          if (hit) rgb = req.legend[k];
        });
      data.set([...rgb, 255], (Y * PW + X) * 4);
    }
  return encodePng({ width: PW, height: PH, data, colorType: 2 });
}

/** The mock CLI: answers --perception requests, else writes an opaque scene. `seen` = argvs. */
export function perceptionCli(fallback) {
  const seen = [];
  const runCli = async (x) => {
    const { argv } = x;
    const reqPath = flagOf(argv, "--perception");
    if (!reqPath) return fallback(x);
    seen.push({ argv, req: JSON.parse(readFileSync(reqPath, "utf8")) });
    const out = flagOf(argv, "--out");
    writeFileSync(out, paint(seen.at(-1).req));
    return { code: 0, results: [{ ok: true, outPath: out, estCostUsd: 0.0544 }] };
  };
  return { seen, runCli };
}
