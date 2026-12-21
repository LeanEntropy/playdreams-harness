// jen-asset-qa-checks — pure, decidable checks on one RGBA image (the shape png-codec decodes to),
// run on a generated or sourced asset BEFORE the Jen verdict: alpha usage, an alpha-edge halo
// (key-colour or light fringe; a dark outline is art, not a halo), interior punched-out alpha,
// bounds that clip the subject or leave dead margins, and two heuristics that only WARN (soft-alpha
// mass = a baked glow or shadow; a painted drop-shadow band under the opaque core, censused by
// jen-asset-qa-shadow.mjs). Given opts.master, the glyph silhouette gate (jen-asset-qa-glyph.mjs) runs.
// Ported from scenario-labs/skills skills/scenario-game-assets/SKILL.md (MIT, (c) 2026 Scenario).
import { glyphFindings } from "./jen-asset-qa-glyph.mjs";
import { shadowCensus } from "./jen-asset-qa-shadow.mjs";
import { labelComponents } from "./jen-frames-matte.mjs";
import { alphaBBox, cropRgba } from "./jen-remove-bg.mjs";

const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

export function alphaStats({ data }) {
  const s = { transparent: 0, partial: 0, opaque: 0 };
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] === 0) s.transparent++;
    else if (data[i] === 255) s.opaque++;
    else s.partial++;
  }
  return s;
}

export function pngDeclaresAlpha(buf) {
  if (buf[25] === 4 || buf[25] === 6) return true;
  let off = 8;
  while (off + 8 <= buf.length) {
    const type = buf.toString("latin1", off + 4, off + 8);
    if (type === "tRNS") return true;
    if (type === "IDAT" || type === "IEND") return false;
    off += 12 + buf.readUInt32BE(off);
  }
  return false;
}

export function edgeHalo(img, { key = null, keyTol = 60, lightDelta = 60 } = {}) {
  const { width: w, height: h, data } = img;
  const a = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 255 : data[(y * w + x) * 4 + 3]);
  const edge = (x, y) =>
    a(x, y) >= 16 && (a(x - 1, y) < 16 || a(x + 1, y) < 16 || a(x, y - 1) < 16 || a(x, y + 1) < 16);
  let ring = 0;
  let flagged = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!edge(x, y)) continue;
      ring++;
      const i = (y * w + x) * 4;
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
      if (key && Math.hypot(r - key.r, g - key.g, b - key.b) <= keyTol) {
        flagged++;
        continue;
      }
      let sum = 0;
      let n = 0;
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h || a(xx, yy) !== 255 || edge(xx, yy)) continue;
          const j = (yy * w + xx) * 4;
          sum += lum(data[j], data[j + 1], data[j + 2]);
          n++;
        }
      if (n && lum(r, g, b) - sum / n > lightDelta) flagged++;
    }
  return { ring, flagged, fraction: ring ? flagged / ring : 0 };
}

export function interiorHoles(img, { alphaCut = 128, minArea = null } = {}) {
  const { width: w, height: h, data } = img;
  const mask = new Uint8Array(w * h);
  let solid = 0;
  for (let p = 0; p < mask.length; p++) {
    if (data[p * 4 + 3] < alphaCut) mask[p] = 1;
    else solid++;
  }
  const { labels, count, sizes } = labelComponents(mask, w, h);
  const border = new Set();
  for (let x = 0; x < w; x++) border.add(labels[x]).add(labels[(h - 1) * w + x]);
  for (let y = 0; y < h; y++) border.add(labels[y * w]).add(labels[y * w + w - 1]);
  const min = minArea ?? Math.max(16, Math.round(solid * 0.001));
  const holes = new Map();
  for (let k = 1; k <= count; k++)
    if (!border.has(k) && sizes[k - 1] >= min)
      holes.set(k, { area: sizes[k - 1], box: { minX: w, minY: h, maxX: -1, maxY: -1 } });
  if (holes.size)
    for (let p = 0; p < labels.length; p++) {
      const hole = holes.get(labels[p]);
      if (!hole) continue;
      const x = p % w;
      const y = (p - x) / w;
      hole.box.minX = Math.min(hole.box.minX, x);
      hole.box.minY = Math.min(hole.box.minY, y);
      hole.box.maxX = Math.max(hole.box.maxX, x);
      hole.box.maxY = Math.max(hole.box.maxY, y);
    }
  return [...holes.values()];
}

export function boundsReport(img) {
  const box = alphaBBox(img.data, img.width, img.height);
  if (!box) return { box: null, margins: null, touches: [] };
  const margins = {
    left: box.minX,
    top: box.minY,
    right: img.width - 1 - box.maxX,
    bottom: img.height - 1 - box.maxY,
  };
  const touches = Object.entries(margins).flatMap(([side, m]) => (m === 0 ? [side] : []));
  return { box, margins, touches };
}

export function bakedEffects(stats) {
  const soft = stats.partial / Math.max(1, stats.partial + stats.opaque);
  return soft > 0.25
    ? [`soft-alpha mass is ${(soft * 100).toFixed(0)}% of the subject: a baked glow or shadow?`]
    : [];
}

const boxText = (b) => `(${b.minX},${b.minY})-(${b.maxX},${b.maxY})`;

function alphaFindings(img, stats, b, o, add) {
  if (stats.transparent === 0) {
    add("fail", "no-alpha", "no transparent pixels: an opaque background is baked in");
    return;
  }
  const halo = edgeHalo(img, { key: o.key });
  if (halo.fraction > o.haloMax)
    add(
      "fail",
      "halo",
      `${(halo.fraction * 100).toFixed(1)}% of the alpha edge is fringe (${halo.flagged}/${halo.ring} px): re-key with a wider tolerance`,
    );
  const holes = interiorHoles(img);
  if (holes.length && !o.allowHoles) {
    const big = holes.reduce((m, h) => (h.area > m.area ? h : m));
    add(
      "fail",
      "holes",
      `${holes.length} interior see-through hole(s), largest ${big.area} px at (${big.box.minX},${big.box.minY}): pass --allow-holes if intended`,
    );
  }
  if (b.touches.length)
    add("fail", "clipped", `the subject touches the ${b.touches.join(", ")} edge`);
  if (o.asReference) {
    const wide = Object.entries(b.margins).filter(([, m]) => m > o.pad);
    if (wide.length)
      add(
        "fail",
        "untrimmed",
        `crop to bounds before using it as a reference (${wide.map(([s, m]) => `${s} ${m}px`).join(", ")})`,
      );
  }
  for (const w of bakedEffects(stats)) add("warn", "baked-effect", w);
  const s = shadowCensus(img);
  if (s.status === "shadow")
    add(
      "warn",
      "painted-shadow",
      `a painted shadow band ${boxText(s.band)} under a ${s.foot.width}-column foot: anchor on the core ${boxText(s.boxWithoutBand)}, not ${boxText(s.boxWithBand)}`,
    );
}

export function qaImage(img, opts = {}) {
  const o = {
    expect: "alpha",
    key: null,
    haloMax: 0.05,
    allowHoles: false,
    asReference: false,
    pad: 4,
    ...opts,
  };
  const findings = [];
  const add = (severity, check, message) => findings.push({ severity, check, message });
  const stats = alphaStats(img);
  if (stats.transparent === img.width * img.height) {
    add("fail", "empty", "the image is fully transparent");
    return findings;
  }
  if (o.expect === "opaque") {
    if (stats.transparent + stats.partial > 0)
      add(
        "fail",
        "unexpected-alpha",
        `${stats.transparent + stats.partial} px are not opaque in an opaque asset`,
      );
  } else alphaFindings(img, stats, boundsReport(img), o, add);
  if (o.master)
    findings.push(
      ...glyphFindings(img, o.master, { minIou: o.glyphMinIou, inkTol: o.glyphInkTol }),
    );
  return findings;
}

export function splitGrid(img, cols, rows) {
  const cw = Math.floor(img.width / cols);
  const ch = Math.floor(img.height / rows);
  const cells = [];
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++) {
      const box = {
        minX: col * cw,
        minY: row * ch,
        maxX: col * cw + cw - 1,
        maxY: row * ch + ch - 1,
      };
      cells.push({ row, col, img: cropRgba(img.data, img.width, img.height, box, 0) });
    }
  return cells;
}
