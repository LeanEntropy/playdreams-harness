#!/usr/bin/env node
// ui-scene — reading a scene's ADDRESSABLE NODES, a frame's geometry, and a capture's real pixel
// dimensions. The three primitives ui-fidelity.mjs stands on, and each of them was a hole.
//
// THE NODE PATTERN WAS A TEXT SCRAPE. `/\[node\s+name="([^"]+)"/g` with no anchor counts a COMMENT,
// a string property value and a dead declaration as nodes. An adversarial review built a "screen"
// whose nodes existed only inside comment text and the gate reported it decomposed. A node header
// is a LINE — it starts one, it ends one, and it declares a type, a parent or an instance.
//
// THE CAPTURE WAS NEVER OPENED. `captureResolution` was required and never parsed; the capture
// itself need only be a non-empty string. A required field feeding no computation is the column of
// nulls that reads as rigour. `imageDimensions` reads the file's own header, so the declared
// resolution is CORROBORATED by the artifact instead of asserted beside it.
import { existsSync, readFileSync } from "node:fs";

// Engine-agnostic by table. What counts as an INDIVIDUALLY ADDRESSABLE node — the thing you must be
// able to point at to reskin or replace it.
//
// Godot: a `[node ...]` header, anchored to both ends of its own line. `type=` is NOT required on
// its own, because an INSTANCED sub-scene (`[node name="CoinBadge" parent="." instance=ExtResource(…)]`)
// carries no `type=` and is the BEST form of decomposition this check exists to reward — refusing it
// would fail the ideal build. What is required is that the line declare a type, a parent or an
// instance, which no comment and no string value does.
export const NODE_PATTERNS = {
  godot: {
    line: /^\[node\s+name="([^"]*)"([^\]\n]*)\]\s*$/gm,
    requires: /\b(?:type|parent|instance)\s*=/,
  },
  // Unity YAML: `m_Name` at the start of its own line, at the shallow indent a GameObject's own
  // name sits at. A `#` comment or a nested value cannot reach column 0-4 with nothing but spaces.
  unity: { line: /^ {0,4}m_Name:\s*(\S.*?)\s*$/gm, requires: null },
  // Web: a serialised scene is JSON, so it is PARSED rather than scraped — an `id` that is a real
  // key is a node, an "id" appearing inside some unrelated string is not. HTML falls back to the
  // attribute form, which must sit inside a tag.
  web: { line: /<[a-z][^>]*\bid=["']([^"']+)["'][^>]*>/gim, requires: null, json: true },
};

/** Every `id`/`name` string value that is a real KEY somewhere in a parsed JSON scene. */
function jsonNodeNames(value, out = new Set(), depth = 0) {
  if (depth > 40 || value == null || typeof value !== "object") return out;
  if (Array.isArray(value)) {
    for (const v of value) jsonNodeNames(v, out, depth + 1);
    return out;
  }
  for (const [k, v] of Object.entries(value)) {
    if ((k === "id" || k === "name") && typeof v === "string" && v.trim()) out.add(v.trim());
    else jsonNodeNames(v, out, depth + 1);
  }
  return out;
}

/**
 * The addressable node names a scene file DECLARES — never the ones its text merely contains.
 * A presence check on names, and it says so: it cannot tell a real widget from an empty node with
 * the right name. What it now cannot be fooled by is text that is not a declaration at all.
 */
export function sceneNodes(text, engine) {
  const spec = NODE_PATTERNS[engine ?? ""];
  if (!spec || text == null) return [];
  const src = String(text);
  const out = new Set();
  if (spec.json) {
    try {
      const parsed = JSON.parse(src);
      for (const n of jsonNodeNames(parsed)) out.add(n);
      return [...out];
    } catch {
      // not JSON — an HTML/DOM description, read below
    }
  }
  for (const m of src.matchAll(new RegExp(spec.line.source, spec.line.flags))) {
    const name = (m[1] ?? "").trim();
    if (!name) continue;
    if (spec.requires && !spec.requires.test(m[2] ?? "")) continue;
    out.add(name);
  }
  return [...out];
}

/** `WxH` -> {w,h}. A box's coverage cannot be judged without the frame it was measured in. */
export function parseResolution(s) {
  const m = String(s ?? "").match(/^(\d{2,5})\s*[x×]\s*(\d{2,5})$/i);
  return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
}

// An element clipped by the edge of the frame is real and is measured by its visible rect, so a
// little overshoot is legitimate. `(-9000,-9000,1,1)` is not overshoot — it is a rectangle that
// evades a coverage test by not being in the picture. 2% of the frame separates the two.
export const FRAME_SLACK = 0.02;

/** Why this box cannot be in this frame — or null. Both must be present for a verdict. */
export function boxOutsideFrame(box, resolution) {
  const r = parseResolution(resolution);
  const finite = (n) => typeof n === "number" && Number.isFinite(n);
  if (!r || !box || !["x", "y", "w", "h"].every((k) => finite(box[k]))) return null;
  const sx = r.w * FRAME_SLACK;
  const sy = r.h * FRAME_SLACK;
  if (box.x >= -sx && box.y >= -sy && box.x + box.w <= r.w + sx && box.y + box.h <= r.h + sy)
    return null;
  return (
    `box {x:${box.x}, y:${box.y}, w:${box.w}, h:${box.h}} falls outside the frame it declares ` +
    `(${r.w}x${r.h}, ${Math.round(FRAME_SLACK * 100)}% overshoot allowed for an element clipped at the edge) — ` +
    "a rectangle that is not IN the frame measures nothing on screen, and an impossible one evades every coverage test by not being in the picture"
  );
}

// ── the capture's own pixel dimensions ───────────────────────────────────────
// Read from the file's header, so `captureResolution` is corroborated by the artifact rather than
// asserted beside it. PNG (what run-capture.mjs emits) and JPEG only: a format whose dimensions
// cannot be read cannot corroborate anything, and that is a refusal, not a shrug.
export function imageDimensions(path) {
  let b;
  try {
    if (!existsSync(path)) return { ok: false, why: `no file at ${path}` };
    b = readFileSync(path);
  } catch (e) {
    return { ok: false, why: `${path} could not be read (${e.message})` };
  }
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a) {
    if (b.toString("latin1", 12, 16) !== "IHDR")
      return { ok: false, why: `${path} is a PNG with no IHDR header` };
    return { ok: true, w: b.readUInt32BE(16), h: b.readUInt32BE(20), format: "png" };
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length; ) {
      if (b[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = b[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const len = b.readUInt16BE(i + 2);
      if (
        ((marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf)) &&
        i + 9 < b.length
      )
        return { ok: true, h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7), format: "jpeg" };
      if (len < 2) break;
      i += 2 + len;
    }
    return { ok: false, why: `${path} is a JPEG with no readable frame header` };
  }
  return {
    ok: false,
    why: `${path} is not a readable PNG or JPEG — a capture whose own pixel dimensions cannot be read cannot corroborate the \`captureResolution\` beside it, and an uncorroborated resolution is the scale the whole comparison is computed in`,
  };
}
