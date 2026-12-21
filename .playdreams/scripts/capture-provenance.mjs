// capture-provenance — the honest label on a captured frame: WHAT made the pixels (`origin`) and
// WHAT drove the game while it ran (`input`), plus the build revision and the PNG's sha256, in the
// frame's `<png>.json` sidecar. A store, a reviewer or Jen can then tell an engine capture of a
// constructed state from a live-play frame, a render or concept art — and tell whether the bytes on
// disk are still the bytes that were captured.
//
//   origin: engine-capture | render | concept | motion-reference | device-import | unknown
//   input:  scripted (an input sequence drove it) | live (a person played) | posed (state/camera set
//           up, no input) | none (booted and waited)
//
// Written by the capture runners (run-capture-cli / run-capture-shot for Godot, run-web-capture,
// unity-verify-record --png); read by marketing-shots `place` and the store check
// (store-shot-provenance.mjs). Never throws on a write — a label must never fail a capture.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { gitHeadSha } from "./lib/git-head.mjs";

export const ORIGINS = [
  "engine-capture",
  "render",
  "concept",
  "motion-reference",
  "device-import",
  "unknown",
];
export const INPUTS = ["scripted", "live", "posed", "none"];
// Origins that are not gameplay as a player sees it: never a gameplay screenshot.
export const NOT_GAMEPLAY = ["render", "concept", "motion-reference"];

export const sidecarPathFor = (pngPath) => `${pngPath}.json`;

export function sha256File(p) {
  try {
    return createHash("sha256").update(readFileSync(p)).digest("hex");
  } catch {
    return null;
  }
}

export function readSidecar(pngPath) {
  try {
    const v = JSON.parse(readFileSync(sidecarPathFor(pngPath), "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/** The provenance object (pure but for the HEAD read). Unknown enum values become `unknown`/`none`. */
export function captureProvenance({ origin, input, inputFile, label, root = ".", pngPath } = {}) {
  const head = gitHeadSha(root);
  return {
    origin: ORIGINS.includes(origin) ? origin : "unknown",
    input: INPUTS.includes(input) ? input : "none",
    revision: head ? head.slice(0, 12) : null,
    ...(inputFile ? { inputFile: String(inputFile) } : {}),
    ...(label ? { label: String(label) } : {}),
    ...(pngPath ? { sha256: sha256File(pngPath) } : {}),
  };
}

/**
 * Merge `provenance` into `<png>.json` (creating it when absent; any other sidecar keys are kept).
 * Returns the provenance written, or null when the write failed (reported, never thrown).
 */
export function stampCaptureSidecar(pngPath, opts = {}, { warn = console.error } = {}) {
  try {
    const provenance = captureProvenance({ ...opts, pngPath });
    const next = { ...(readSidecar(pngPath) ?? {}), provenance };
    writeFileSync(sidecarPathFor(pngPath), `${JSON.stringify(next, null, 2)}\n`);
    return provenance;
  } catch (e) {
    warn(`[capture-provenance] WARNING: no provenance sidecar for ${pngPath}: ${e.message}`);
    return null;
  }
}

/** Copy a frame's provenance to the frame's copy (e.g. a staged store shot). */
export function copySidecar(srcPng, dstPng) {
  const s = readSidecar(srcPng);
  if (!s) return false;
  try {
    writeFileSync(sidecarPathFor(dstPng), `${JSON.stringify(s, null, 2)}\n`);
    return true;
  } catch {
    return false;
  }
}
