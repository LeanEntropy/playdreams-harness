// Video models that are no longer offered. Google shut Veo down, so nothing can buy it, and a job
// that was still open cannot be collected. Old records keep their model, price and history. Pure.
import { info, OMNI_MODEL_ID } from "./omni-modes.mjs";

const VEO = {
  label: "Veo",
  replacement: OMNI_MODEL_ID,
  replacementLabel: info.models[0].label,
  gone: "Google shut the video model Veo down on October 22, 2026",
};

/** The retired model `modelId` names, or null. */
export const retiredModel = (modelId) => (/^veo-/i.test(String(modelId ?? "")) ? VEO : null);

/**
 * Why the open job of this take can never be collected, or null for a model that is still served.
 * A record that names no model is from the time when Veo was the only one.
 */
export function uncollectable(modelId) {
  const r = modelId ? retiredModel(modelId) : VEO;
  if (!r) return null;
  return `${r.gone}, so this job can't be collected. It may have been charged and stays counted in the limits; only Google's own bill tells.`;
}

/**
 * Stands in for the adapter of a take whose model none offers. It never touches the network and
 * cannot submit: a poll ends the job as failed with unknown billing, which keeps its money counted.
 */
export function retiredProvider(modelId) {
  const message =
    uncollectable(modelId) ??
    `no video model "${modelId}" is installed, so this job can't be collected; it stays counted in the limits.`;
  return {
    retired: true,
    info: { providerId: "retired", models: [], credentials: [], enabled: false },
    poll: async () => ({
      ...{ state: "failed", progress: null, error: { code: "MODEL_RETIRED", message }, raw: {} },
      billing: { status: "unknown", usd: null },
    }),
    cancel: async () => ({ ok: false, reason: message }),
  };
}
