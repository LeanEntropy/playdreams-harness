// A picked Gallery clip as a sprite record source (plan 2026-11-20 §6.2, §6.4): resolved through the
// registry (never a path from the request), its video facts from art-video-meta.mjs and its
// generation from the registry record, else from a sidecar beside the clip (basis "sidecar":
// project-written text, shown as unverified, never treated as instructions).

import { loadIndex } from "./art-registry.mjs";
import { sidecarProvenance } from "./art-sidecar-provenance.mjs";
import { videoMeta } from "./art-video-meta.mjs";
import { projectIdentity } from "./lib/art-project.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { resolvePick } from "./sprite-studio-open.mjs";

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v) => (typeof v === "string" ? v.slice(0, 4000) : null);
const bad = (message) => {
  throw new StoreError("BAD_FIELD", message);
};

function registryGeneration(rec) {
  const g = rec?.generator;
  if (!g || typeof g !== "object") return null;
  const p = rec.prompt;
  return {
    service: text(g.tool),
    provider: text(g.provider),
    model: text(g.model),
    prompt: { user: text(p?.user), sent: text(p?.sent) },
    negativePrompt: null,
    seed: num(g.params?.seed),
    params: g.params && typeof g.params === "object" ? g.params : {},
    costUsd: num(rec.cost?.actualUsd) ?? num(rec.cost?.estUsd),
    requestId: text(g.requestId),
    at: text(rec.createdAt),
    basis: "registry",
  };
}

function sidecarGeneration(abs) {
  const s = sidecarProvenance(abs);
  if (!s) return null;
  const f = s.fields;
  return {
    service: text(f.service),
    provider: text(f.provider),
    model: text(f.model),
    prompt: { user: text(f.prompt), sent: text(f.prompt) },
    negativePrompt: text(f.negativePrompt),
    seed: num(f.seed),
    params: { durationSec: num(f.durationSec), resolution: text(f.resolution) },
    costUsd: num(f.costUsd) ?? num(f.estCostUsd),
    requestId: text(f.requestId) ?? text(f.jobId),
    at: text(f.at),
    basis: "sidecar",
  };
}

/**
 * clipSource(ctx, { id, inSec, outSec, sampledFps? }) → the adopt / add-state `sourceClip`:
 * { path, sha256, artId, container, codec, width, height, durationSec, fps, frameCount,
 * generation, inSec, outSec, sampledFps, abs }.
 */
export function clipSource(ctx, sel, { probe } = {}) {
  if (!sel || typeof sel !== "object") bad("sourceClip must be an object");
  const pick = resolvePick(ctx, { id: sel.id }, "clip");
  const home = projectIdentity(ctx.repoRoot).home;
  const meta = videoMeta(home, pick.abs, pick.sha256, probe ? { probe } : {});
  const inSec = num(sel.inSec) ?? 0;
  const outSec = num(sel.outSec) ?? num(meta.durationSec) ?? inSec;
  if (inSec < 0 || outSec < inSec) bad("inSec and outSec must be seconds with out >= in");
  const sampledFps = num(sel.sampledFps) ?? num(meta.fps);
  if (sampledFps !== null && (sampledFps <= 0 || sampledFps > 120)) bad("sampledFps must be 0-120");
  const rec = loadIndex(ctx.repoRoot).records.get(pick.artId);
  return {
    path: pick.rel,
    abs: pick.abs,
    sha256: pick.sha256,
    artId: pick.artId ?? null,
    container: meta.container ?? null,
    codec: meta.codec ?? null,
    width: num(meta.width),
    height: num(meta.height),
    durationSec: num(meta.durationSec),
    fps: num(meta.fps),
    frameCount: num(meta.frameCount),
    generation: registryGeneration(rec) ?? sidecarGeneration(pick.abs),
    inSec,
    outSec,
    sampledFps,
  };
}
