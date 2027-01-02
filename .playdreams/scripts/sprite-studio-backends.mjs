// The catalogue the Image Studio route renders from. It adds NO provider code, NO pricing table
// and NO retry policy: every price comes from cost-ledger's existing table, ref capability comes
// from jen-generate-cli's own REF_CAPABLE_BACKENDS, and native-alpha / quality-tier facts come
// from transparency.mjs's own registries — all imports, never a second hand-kept copy. Adding a
// model to those registries makes it appear here with no second edit.
import { estimateCostDetailed, priceKnown, providerFor } from "./cost-ledger.mjs";
import { canonicalModelId, IMAGE_MODEL_PROFILES, profileFor } from "./image-model-profiles.mjs";
import { DEFAULT_OPENAI_IMAGE_MODEL, OPENAI_IMAGE_MODEL_IDS, PRICING } from "./jen-config.mjs";
import { REF_CAPABLE_BACKENDS } from "./jen-generate-cli.mjs";
import { RUNCOMFY_EDIT_MODELS, RUNCOMFY_GPT_IMAGE_2 } from "./runcomfy-models.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { NATIVE_ALPHA_MODELS, QUALITY_TIERS, qualityTiersFor } from "./transparency.mjs";

export const DEFAULT_BACKEND = "openai";
export const DEFAULT_MODEL = DEFAULT_OPENAI_IMAGE_MODEL; // "gpt-image-2.5-flare"
export const SIZES = ["1024x1024", "1024x1536", "1536x1024"];
// Single-sourced from transparency.mjs's own union (the widest vocabulary any openai model
// accepts) rather than retyped here — a model gaining a new tier changes this for free.
export const QUALITIES = QUALITY_TIERS;

// A dated snapshot id (…-YYYY-MM-DD) pins a specific version for reproducibility; it is a pinning
// mechanism, not a separate shopfront choice. Excluding it is itself a registry-derived rule (a
// shape test on the id), not a hand-maintained exclude list, so a future dated snapshot is
// skipped the same way without anyone touching this file.
const DATED_SNAPSHOT_RE = /-\d{4}-\d{2}-\d{2}$/;

// What the per-model knowledge module (image-model-profiles.mjs) says the shopfront shows: label,
// note, ref cap, size list, alpha method, extra capabilities and the prompting do's and don'ts.
const profileFields = (p) =>
  p
    ? {
        label: p.label,
        note: p.note ?? null,
        sizes: p.sizes,
        alphaMethod: p.transparency,
        capabilities: p.capabilities ?? {},
        tips: { dos: p.prompting.dos, donts: p.prompting.donts },
      }
    : {};

function openaiModelEntry(id) {
  const p = profileFor(id);
  const refCapable = REF_CAPABLE_BACKENDS.includes("openai");
  return {
    backend: "openai",
    id,
    label: id,
    note: null,
    sizes: SIZES,
    ...profileFields(p),
    refCapable,
    maxRefs: refCapable ? (p?.maxRefs ?? 16) : 0,
    nativeAlpha: NATIVE_ALPHA_MODELS.has(id),
    qualities: qualityTiersFor({ backend: "openai", model: id }) ?? QUALITIES,
  };
}

// The openai portion of the catalogue is DERIVED from OPENAI_IMAGE_MODEL_IDS (jen-config.mjs) —
// add a model there (and to NATIVE_ALPHA_MODELS / QUALITY_TIERS_BY_MODEL in transparency.mjs) and
// it appears here with no second edit; nobody has to remember this file exists. A retired model is
// known there, for old records, and not offered here.
const OPENAI_MODELS = OPENAI_IMAGE_MODEL_IDS.filter(
  (id) => !DATED_SNAPSHOT_RE.test(id) && !profileFor(id)?.retired,
).map(openaiModelEntry);

// Non-OpenAI backends: no native alpha, no quality axis. The rows are DERIVED where the generator
// has a registry — google models are the profiled Nano Banana models; RunComfy edit models
// are the RUNCOMFY_EDIT_MODELS ids with their own published price (an unpriced edit model would
// bill at the flat rate, a guess the shopfront should not advertise). Only the label is local.
// `maxRefs`: 0 = takes none, a number = the model's own cap (google: its profile).
const flatKey = {
  note: "flat key, no native alpha",
  nativeAlpha: false,
  qualities: ["auto"],
  sizes: SIZES,
  alphaMethod: "flat-key+jen-remove-bg",
};
const OTHER_PRESENTATION = { "blackforestlabs/flux-3/image-edit": "RunComfy / FLUX.3 edit" };
const otherEntry = (backend, id, maxRefs, extra = {}) => ({
  backend,
  id,
  label: OTHER_PRESENTATION[id] ?? id,
  ...flatKey,
  refCapable: maxRefs !== 0,
  maxRefs,
  ...extra,
});
const GOOGLE_MODELS = IMAGE_MODEL_PROFILES.filter((p) => p.backend === "google").map((p) =>
  otherEntry("google", p.id, REF_CAPABLE_BACKENDS.includes("google") ? p.maxRefs : 0, {
    ...profileFields(p),
    nativeAlpha: p.transparency === "native-alpha",
  }),
);
const RUNCOMFY_EDIT = Object.entries(RUNCOMFY_EDIT_MODELS)
  .filter(([id]) => PRICING[id]?.perImageUsd != null)
  .map(([id, spec]) =>
    otherEntry("runcomfy", id, spec.maxRefs, {
      refsRequired: true,
      note: `edit model: 1-${spec.maxRefs} refs, flat key, no native alpha`,
    }),
  );
const OTHER_MODELS = [
  ...GOOGLE_MODELS,
  otherEntry("runcomfy", "blackforestlabs/flux-2/dev/text-to-image", 0, {
    label: "RunComfy / FLUX",
  }),
  ...RUNCOMFY_EDIT,
  otherEntry("runcomfy", RUNCOMFY_GPT_IMAGE_2.id, 0, {
    label: "RunComfy / GPT-Image-2",
    qualities: RUNCOMFY_GPT_IMAGE_2.qualities,
  }),
  otherEntry("comfyui-local", "local", 0, { label: "ComfyUI (local)" }),
];

export const IMAGE_MODELS = [...OPENAI_MODELS, ...OTHER_MODELS];

/** The catalogue entry for a backend/model pair, or undefined. */
export const modelEntry = (backend, model) => {
  const id = canonicalModelId(model);
  return IMAGE_MODELS.find((m) => m.backend === backend && m.id === id);
};

const KEY_ENV = {
  openai: "OPENAI_API_KEY",
  google: "GEMINI_API_KEY",
  runcomfy: "RUNCOMFY_TOKEN",
  "comfyui-local": null,
};

// The ONE pricing table every spend path reads: the config's costLedger.pricing (PRICING in
// jen-config.mjs). The studio catalogue, its quote and the chat's job quote all go through here.
export const pricingOf = (cfg) => cfg?.costLedger?.pricing ?? {};

const cellPriced = (m, size, quality, pricing) =>
  priceKnown({ provider: providerFor(m.backend), model: m.id, size, quality, pricing });

/**
 * A catalogue entry cut down to what can be bought at a known price, or null when nothing can.
 * Sizes keep any priced quality; qualities must be priced at EVERY kept size, so each size x
 * quality pair the studio can send is a priced cell by construction (no hole between dropdowns).
 * Unpriced tiers (auto, on every OpenAI model) need a human-declared price,
 * which only the chat's --allow-unpriced-spend path carries; the studio does not offer them.
 */
export function pricedEntry(m, pricing) {
  const qs = m.qualities?.length ? m.qualities : ["auto"];
  const sizes = (m.sizes ?? SIZES).filter((s) => qs.some((q) => cellPriced(m, s, q, pricing)));
  const qualities = qs.filter((q) => sizes.every((s) => cellPriced(m, s, q, pricing)));
  if (!sizes.length || !qualities.length) return null;
  return { ...m, sizes, qualities, ...(m.id === DEFAULT_MODEL ? { isDefault: true } : {}) };
}

/** The catalogue the studio offers: every runnable model with at least one priced size x quality. */
export const pricedModels = (cfg) =>
  IMAGE_MODELS.filter((m) => m.backend !== "comfyui-local") // cannot run yet: image-backend-choice.mjs
    .map((m) => pricedEntry(m, pricingOf(cfg)))
    .filter(Boolean);

export function listBackends(cfg) {
  const offered = pricedModels(cfg);
  return Object.keys(KEY_ENV).map((backend) => {
    const keyEnv = KEY_ENV[backend];
    const keyPresent = keyEnv ? Boolean(cfg.secretsPresent?.[backend]) : true;
    return {
      backend,
      keyEnv,
      keyPresent,
      refCapable: REF_CAPABLE_BACKENDS.includes(backend),
      models: offered.filter((m) => m.backend === backend),
      // Not a banner: the studio greys the backend's models with "(no token)" and puts the env
      // var in their tooltip. This text is what an agent's NO_BACKEND refusal carries.
      disabledReason: keyPresent
        ? null
        : `no token for ${backend}: set ${keyEnv} in the project .env`,
    };
  });
}

/** NO_BACKEND, naming the env var, when `backend` needs a key this box does not have. */
export function assertBackendKey(cfg, backend) {
  const be = listBackends(cfg ?? {}).find((x) => x.backend === backend);
  if (!be?.keyPresent)
    throw new StoreError("NO_BACKEND", be?.disabledReason ?? `no key for ${backend}`);
}

// The single mapping from the generator's five-valued cost basis (table | flat | provisional |
// declared | unknown) to the plan's three-valued billingBasis (measured | declared | none) — the
// ONE place this collapse happens, so Tasks 16/18/19/24 read it here instead of each inventing
// their own. "measured" means a run REPORTED a figure; nothing has run yet at estimate time, so
// table/flat/provisional/declared all become "declared" — a pricing-table upper bound standing in
// for the real cost. "provisional" is a CONFIDENCE annotation for the UI, not a billing state, so
// it is deliberately NOT a fourth billingBasis value — callers keep the raw `basis` alongside this
// field to show that distinction. "unknown" must be unreachable here (estimateBatchUsd throws
// UNPRICED_MODEL before it can arrive); if it ever does, fail loudly rather than mapping it to
// "declared", which would silently understate an unpriced spend as an ordinary reservation.
export function billingBasisFor(basis) {
  if (basis === "table" || basis === "flat" || basis === "provisional" || basis === "declared")
    return "declared";
  throw new StoreError(
    "UNPRICED_MODEL",
    `cost basis "${basis}" cannot be billed — refusing to reserve against an unknown price`,
  );
}

// The reserve is a DECLARED UPPER BOUND from the existing table; the charged figure (recorded
// elsewhere, once billing resolves) is what the run actually reports. The two are allowed to
// differ and the UI labels them. `basis` is passed through from estimateCostDetailed UNTOUCHED —
// "provisional" (a 2.5-family cell copied from gpt-image-2, unmeasured tokens-per-image) must
// reach the caller as "provisional", never silently relabelled "table" — while `billingBasis` is
// the same figure collapsed into the plan's three-valued vocabulary via billingBasisFor.
export function estimateBatchUsd({ backend, model, size, quality, count, cfg }) {
  const provider = providerFor(backend);
  const pricing = pricingOf(cfg);
  if (!priceKnown({ provider, model, size, quality, pricing }))
    throw new StoreError(
      "UNPRICED_MODEL",
      `no pricing for ${model}/${size}/${quality} — refusing to spend on an unpriced model. Add it to PRICING in jen-config.mjs.`,
    );
  const { estCostUsd, basis } = estimateCostDetailed({
    provider,
    model,
    size,
    quality,
    n: count,
    pricing,
  });
  if (estCostUsd == null)
    throw new StoreError(
      "UNPRICED_MODEL",
      `cost for ${model}/${size}/${quality} is unknown; refusing to spend`,
    );
  return { upperBoundUsd: estCostUsd, basis, billingBasis: billingBasisFor(basis) };
}
