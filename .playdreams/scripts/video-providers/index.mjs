// The video-provider registry. The UI and the job runner know only this shape: providers keyed by
// their providerId, each a module implementing the spec §5.4 contract (info, estimateCost,
// validateRequest, submit, poll, fetchResult, cancel). Adding a provider is one import and one entry
// here — the Generate stage renders its controls from each info's `modes` and `conditioning`, never
// from a hardcoded model id, so a new model appears with no UI change. Mirrors the image side's
// sprite-studio-backends catalogue: a registry adds no provider code and no second pricing table.
import * as omni from "./omni.mjs";
import { retiredProvider } from "./retired-models.mjs";
import * as wan from "./wan.mjs";
import * as wanDashscope from "./wan-dashscope.mjs";
import { resolveWanProvider } from "./wan-select.mjs";

// The default model is Wan 2.2, on the provider wan-select.mjs resolves (sprite-studio-take-plan.mjs);
// this order is only the dropdown order.
export const PROVIDERS = {
  [wan.info.providerId]: wan,
  [wanDashscope.info.providerId]: wanDashscope,
  [omni.info.providerId]: omni,
};

/** providerId -> its secretsPresent key in the resolved Jen config (presence only, never a value). */
export const PROVIDER_SECRET = Object.freeze({
  [wan.info.providerId]: "runcomfy",
  [wanDashscope.info.providerId]: "dashscope",
  [omni.info.providerId]: "google",
});

/** The adapter module for a providerId, or undefined if none is registered. */
export function getProvider(providerId) {
  return PROVIDERS[providerId];
}

/** The info blocks only — the model facts the UI renders from, never the adapter functions. */
export function listProviders() {
  return Object.values(PROVIDERS).map((p) => p.info);
}

/**
 * The Generate modal's model table: every model with its provider's key presence and env var, and
 * `isDefault` on Wan 2.2 at the resolved provider. `secretsPresent` absent (a test render) = keyed.
 */
export function videoModelTable({ secretsPresent, setting } = {}) {
  const def = resolveWanProvider({ secretsPresent: secretsPresent ?? {}, setting }).modelId;
  return Object.values(PROVIDERS).flatMap((p) =>
    (p.info.models ?? []).map((m) => ({
      model: m,
      providerId: p.info.providerId,
      keyEnv: p.info.credentials?.[0]?.env ?? null,
      keyPresent: secretsPresent
        ? Boolean(secretsPresent[PROVIDER_SECRET[p.info.providerId]])
        : true,
      isDefault: m.id === def,
    })),
  );
}

/** The adapter that offers modelId, or undefined. Model ids are unique across providers. */
export function providerForModel(modelId) {
  return Object.values(PROVIDERS).find((p) => p.info.models.some((m) => m.id === modelId));
}

/**
 * The adapter that can answer for a stored take: the one that offers its model, else a stand-in that
 * says why the job can't be collected. Never another model's adapter: a job number means nothing
 * there.
 */
export const providerForRecord = (modelId) => providerForModel(modelId) ?? retiredProvider(modelId);

/**
 * The real transport ctx for a provider, from a loadJenConfig() result. The key is read from the
 * resolved config only — never printed; an absent key is "" so the caller's NO_BACKEND check fires.
 * RunComfy also gets its token chain (primary + spares) and, for a job already submitted, the slot
 * NAME that submitted it (`tokenSlot`, from the job record), so its polls use that same token.
 */
export function providerCtxFor(providerId, cfg, { tokenSlot } = {}) {
  const g = cfg?.generation ?? {};
  if (providerId === wan.info.providerId)
    return {
      fetch: globalThis.fetch,
      apiKey: cfg?._resolved?.runcomfyKey ?? "",
      apiKeys: cfg?._resolved?.runcomfyChain ?? [],
      ...(tokenSlot ? { tokenSlot } : {}),
      apiBase: g.runcomfy?.apiBase,
    };
  if (providerId === wanDashscope.info.providerId)
    return {
      fetch: globalThis.fetch,
      apiKey: cfg?._resolved?.dashscopeKey ?? "",
      apiBase: g.dashscope?.apiBase,
    };
  return {
    fetch: globalThis.fetch,
    apiKey: cfg?._resolved?.geminiKey ?? "",
    apiBase: g.gemini?.apiBase,
  };
}
