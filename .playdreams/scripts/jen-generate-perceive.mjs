// The generator side of a Nano Banana 3 perception request: the CLI turns the plan's perception file
// into the prepared input (the source blob composited over grey on Google's exact output raster,
// perception-geometry.mjs) and the verbatim template, and the response is checked BEFORE anything is
// written: the provider's own PNG, 8-bit RGB(A), at the raster the transform expects. A JPEG answer
// or a resized one would silently corrupt flat mask colours and depth, so either is refused.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { checkReturned, freezeTransform, prepareInput } from "./perception-geometry.mjs";
import { decodePng, encodePng, readPngHeader } from "./png-codec.mjs";

export const MAX_REQUEST_BYTES = 18 * 1024 * 1024;
export const MAX_MAP_BYTES = 48 * 1024 * 1024;
const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const fail = (m) => {
  throw new Error(`perception: ${m}`);
};
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

/**
 * The prepared request for one perception spec: { prompt, png (prepared RGB PNG), transform }.
 * The source blob must still hash to the plan's sha256 and its dimensions must reproduce the frozen
 * transform; either mismatch is refused (the paid map would not register against it).
 */
export function preparePerception(spec, { read = readFileSync } = {}) {
  const bytes = read(spec.sourcePath);
  if (spec.source?.sha256 && sha256(bytes) !== spec.source.sha256)
    fail("the source blob no longer matches the plan's sha256");
  const src = decodePng(bytes);
  const t = freezeTransform(src.width, src.height, spec.tier);
  if (JSON.stringify(t) !== JSON.stringify(spec.transform))
    fail("the source no longer reproduces the frozen transform");
  const { rgba } = prepareInput(t, src);
  const png = encodePng({ width: t.prepared.w, height: t.prepared.h, data: rgba, colorType: 2 });
  const bodyBytes = Math.ceil((png.length * 4) / 3) + Buffer.byteLength(spec.prompt) + 4096;
  if (bodyBytes > MAX_REQUEST_BYTES)
    fail(`the request would be ${bodyBytes} bytes (limit ${MAX_REQUEST_BYTES})`);
  return { prompt: spec.prompt, png, transform: t };
}

/**
 * CLI items carrying `perceptionPath` become google perception requests: the template verbatim,
 * the prepared PNG as the only image part, opaque, no taste. Runs AFTER resolveRefs (which would
 * otherwise re-read a ref from disk over the prepared bytes).
 */
export function preparePerceptionItems(items, { read = readFileSync } = {}) {
  return items.map((it) => {
    if (!it.perceptionPath) return it;
    const spec = JSON.parse(String(read(it.perceptionPath)));
    const { prompt, png, transform } = preparePerception(spec, { read });
    const { perceptionPath: _p, ...rest } = it;
    return {
      ...rest,
      backend: "google",
      model: spec.model,
      prompt,
      background: "opaque",
      noTaste: true,
      refs: [
        {
          role: "background",
          path: spec.sourcePath,
          mimeType: "image/png",
          base64: png.toString("base64"),
        },
      ],
      perception: { mode: spec.mode, tier: spec.tier, thinking: spec.thinking, transform },
    };
  });
}

const inline = (p) => p?.inline_data ?? p?.inlineData;

/**
 * The perception map of a response, checked before any write: the last non-thought image part must
 * be labelled image/png, carry a PNG signature, be 8-bit RGB or RGBA, non-interlaced, at most
 * MAX_MAP_BYTES, and sit within the transform's raster tolerance. Returns { data, text, mimeType }.
 */
export function perceptionPart(json, perception) {
  const parts = json?.candidates?.[0]?.content?.parts ?? [];
  const img = parts.filter((p) => inline(p)?.data && p.thought !== true).at(-1);
  const text = parts.find((p) => p.text && p.thought !== true)?.text ?? "";
  if (!img) fail(`no image part in the response${text ? ` (text: ${text.slice(0, 120)})` : ""}`);
  const mimeType = inline(img).mime_type ?? inline(img).mimeType ?? "";
  if (mimeType !== "image/png")
    fail(`the map arrived as ${mimeType || "an unlabelled part"}, not image/png`);
  const data = inline(img).data;
  if (Math.floor((data.length * 3) / 4) > MAX_MAP_BYTES)
    fail(`the map exceeds ${MAX_MAP_BYTES} bytes`);
  const bytes = Buffer.from(data, "base64");
  if (!bytes.subarray(0, 8).equals(PNG_SIG)) fail("the map is labelled image/png but is not a PNG");
  const h = readPngHeader(bytes);
  if (h.bitDepth !== 8 || ![2, 6].includes(h.colorType) || h.interlace !== 0)
    fail(`the map is not 8-bit RGB(A) (depth ${h.bitDepth}, colour type ${h.colorType})`);
  const fit = checkReturned(perception.transform, h.width, h.height);
  if (!fit.ok) fail(fit.reason);
  return { data, text, mimeType };
}
