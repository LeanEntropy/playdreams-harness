// One perception map decoded into its outputs and quality checks, on the SOURCE raster, through the
// frozen transform. Pure: decoded images in, encoded files and checks out. A failed check marks the
// item `partial` (with the reason) and never un-bills it.
import { createHash } from "node:crypto";
import {
  DECODER_VERSION,
  decodeBinary,
  decodeNormals,
  decodePalette,
  maskOutputs,
  planeToSource,
} from "./perception-decode.mjs";
import { decodeDepthMap, exportDepth } from "./perception-depth.mjs";
import {
  checkReturned,
  prepareInput,
  sourceCentres,
  sourceFootprints,
  TRANSFORM_VERSION,
} from "./perception-geometry.mjs";
import { encodePng, encodePng16Gray } from "./png-codec.mjs";

export const NORMALS_GATE = 0.9;
const sha = (s) => createHash("sha256").update(s).digest("hex");
const png = (w, h, data) => encodePng({ width: w, height: h, data });
const grey = (plane, n) => {
  const out = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = plane[i];
    out[i * 4 + 3] = 255;
  }
  return out;
};

/** The derivation key of one output: the inputs that fully determine its bytes. */
export function derivationKey(spec, { mapSha256, sourceSha256 }, kind) {
  const params = {
    target: spec.target ?? null,
    targets: spec.targets ?? null,
    legend: spec.legend ?? null,
    steer: spec.steer ?? null,
  };
  const dv = DECODER_VERSION[spec.mode];
  return sha(
    [mapSha256, sourceSha256, TRANSFORM_VERSION, dv, kind, JSON.stringify(params)].join("|"),
  );
}

function maskItem(spec, map, src, fp) {
  const { width: w, height: h } = src;
  const n = w * h;
  const files = [];
  const checks = {};
  const reasons = [];
  if (!spec.targets) {
    const { empty, fg } = decodeBinary(map);
    const cov = planeToSource(fg, fp, w, h);
    const { mask, cutout } = maskOutputs(cov, src);
    files.push(
      { kind: "cutout", bytes: png(w, h, cutout) },
      { kind: "mask", bytes: png(w, h, mask) },
    );
    checks.coverage = !empty && maskBox(cov, w, h) !== null;
    checks.alignment = alignmentScore(cov, src);
    if (!checks.coverage) reasons.push("coverage: the mask is empty");
    return { files, checks, reasons };
  }
  const { labels, ambiguity } = decodePalette(map, spec.legend);
  const covs = spec.targets.map((_, k) =>
    planeToSource(
      labels.map((l) => (l === k + 1 ? 1 : 0)),
      fp,
      w,
      h,
    ),
  );
  const union = new Float32Array(n);
  for (const c of covs) for (let i = 0; i < n; i++) union[i] = Math.max(union[i], c[i]);
  files.push({ kind: "cutout", bytes: png(w, h, maskOutputs(union, src).cutout) });
  checks.legendAmbiguity = ambiguity;
  checks.targets = spec.targets.map((x, k) => {
    const { mask, cutout } = maskOutputs(covs[k], src);
    files.push(
      { kind: `mask-${x.label}`, bytes: png(w, h, mask) },
      { kind: `cutout-${x.label}`, bytes: png(w, h, cutout) },
    );
    const box = maskBox(covs[k], w, h);
    const c = { label: x.label, coverage: box !== null, alignment: alignmentScore(covs[k], src) };
    if (x.box) c.boxIoU = boxIoU(box, x.box);
    if (x.point) {
      const at = (cv) => cv[x.point.y * w + x.point.x] >= 0.5;
      c.pointInside = at(covs[k]) && !covs.some((o, j) => j !== k && at(o));
    }
    c.centroid = centroid(covs[k], w, h);
    if (!c.coverage) reasons.push(`coverage: ${x.label} is empty`);
    if (c.boxIoU !== undefined && c.boxIoU < 0.5)
      reasons.push(`box: ${x.label} IoU ${c.boxIoU.toFixed(2)} < 0.5`);
    if (c.pointInside === false) reasons.push(`point: ${x.label} is not inside its own mask only`);
    return c;
  });
  return { files, checks, reasons };
}

function normalsItem(spec, map, src, fp, fit) {
  const { width: w, height: h } = src;
  const { alpha } = prepareInput(spec.transform, src);
  const r = decodeNormals(map, fp, src, alpha, fit);
  const files = [
    { kind: "normal", bytes: png(w, h, r.rgba) },
    { kind: "normal-valid", bytes: png(w, h, grey(r.usable, w * h)) },
  ];
  const checks = {
    usableFrac: r.usableFrac,
    unitNormFrac: r.unitNormFrac,
    convention: "opengl-y-up",
    space: "camera",
  };
  const reasons =
    r.usableFrac < NORMALS_GATE
      ? [`normals: usable ${r.usableFrac.toFixed(3)} < ${NORMALS_GATE}`]
      : [];
  return { files, checks, reasons };
}

function depthItem(spec, map, src, fit) {
  const { width: w, height: h } = src;
  const decoded = decodeDepthMap(map);
  const e = exportDepth(decoded, sourceCentres(spec.transform, fit), w, h);
  const files = [];
  if (e.depth16)
    files.push({
      kind: "depth16",
      bytes: encodePng16Gray({ width: w, height: h, data: e.depth16 }),
    });
  files.push(
    { kind: "depth-valid", bytes: png(w, h, e.classes) },
    { kind: "depth", ext: "json", bytes: Buffer.from(`${JSON.stringify(e.meta, null, 2)}\n`) },
    { kind: "depth-preview", bytes: png(w, h, e.preview ?? e.classes) },
  );
  const reasons = e.depth16
    ? []
    : [`depth: valid ${e.meta.validFrac.toFixed(3)} < 0.5, no depth16`];
  return { files, checks: { ...e.meta }, reasons };
}

/**
 * spec = the stored perception block; map / src = decoded RGBA images. Returns
 * { files: [{ kind, ext, bytes }], checks, status: "ok" | "partial", reasons }.
 */
export function decodeOutputs(spec, map, src) {
  const fit = checkReturned(spec.transform, map.width, map.height);
  if (!fit.ok) throw new Error(`perception: ${fit.reason}`);
  if (src.width !== spec.transform.source.w || src.height !== spec.transform.source.h)
    throw new Error("perception: the source blob does not match the frozen transform");
  const fp = spec.mode === "depth" ? null : sourceFootprints(spec.transform, fit);
  const r =
    spec.mode === "mask"
      ? maskItem(spec, map, src, fp)
      : spec.mode === "normals"
        ? normalsItem(spec, map, src, fp, fit)
        : depthItem(spec, map, src, fit);
  return {
    files: r.files.map((f) => ({ ext: "png", ...f })),
    checks: r.checks,
    status: r.reasons.length ? "partial" : "ok",
    reasons: r.reasons,
  };
}

/** The tight box {x, y, w, h} of coverage >= 0.5, or null. */
export function maskBox(cov, w, h) {
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (cov[y * w + x] >= 0.5) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** IoU of two boxes {x, y, w, h}. */
export function boxIoU(a, b) {
  if (!a || !b) return 0;
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  return inter / (a.w * a.h + b.w * b.h - inter);
}

/** IoU of two coverage planes thresholded at 0.5. */
export function maskIoU(a, b) {
  let inter = 0;
  let union = 0;
  for (let i = 0; i < a.length; i++) {
    const p = a[i] >= 0.5;
    const q = b[i] >= 0.5;
    if (p && q) inter++;
    if (p || q) union++;
  }
  return union ? inter / union : 0;
}

/** The coverage-weighted centroid [x, y] (pixel centres), or null for an empty plane. */
export function centroid(cov, w, h) {
  let sx = 0;
  let sy = 0;
  let s = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c = cov[y * w + x];
      sx += c * (x + 0.5);
      sy += c * (y + 0.5);
      s += c;
    }
  return s ? [sx / s, sy / s] : null;
}

/**
 * Alignment: the mean source gradient magnitude on the mask boundary over its image-wide mean. A
 * mask that sits on real edges scores well above 1; a shifted or drifted one falls toward 1.
 */
export function alignmentScore(cov, src) {
  const { width: w, height: h, data } = src;
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const a = data[i * 4 + 3] / 255;
    const l = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    lum[i] = l * a + 128 * (1 - a);
  }
  const at = (x, y) => lum[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
  const on = (x, y) =>
    cov[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))] >= 0.5 ? 1 : 0;
  let all = 0;
  let edge = 0;
  let nEdge = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const g = Math.hypot(at(x + 1, y) - at(x - 1, y), at(x, y + 1) - at(x, y - 1));
      all += g;
      const m = on(x, y);
      if (m !== on(x + 1, y) || m !== on(x - 1, y) || m !== on(x, y + 1) || m !== on(x, y - 1)) {
        edge += g;
        nEdge++;
      }
    }
  const mean = all / (w * h);
  return nEdge && mean > 0 ? edge / nEdge / mean : 0;
}
