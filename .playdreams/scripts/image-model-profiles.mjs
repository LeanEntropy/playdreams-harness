// The per-model knowledge module for image generation: how each model is called, how many refs it
// takes, whether its alpha is native, which sizes and quality tiers it accepts, and how to prompt
// it. ONE source the generator (jen-generate), the transparency policy, the pricing registry, the
// studio catalogue and the prompt builder all read — adding a model here is what makes it exist.
// Pure: no I/O, and no imports beyond the two data files, so jen-config.mjs (the lowest module in
// the generator's graph) can import it without a cycle.
import { GOOGLE_PROFILES } from "./image-model-profiles-google.mjs";
import { OPENAI_PROFILES } from "./image-model-profiles-openai.mjs";

export const IMAGE_MODEL_PROFILES = [...OPENAI_PROFILES, ...GOOGLE_PROFILES];

export const TRANSPARENCY_METHODS = ["native-alpha", "flat-key+jen-remove-bg"];

// Every field a profile must carry. A structural test walks the catalogue against this list, so a
// future model cannot ship half-described.
export const REQUIRED_PROFILE_FIELDS = [
  "id",
  "backend",
  "label",
  "family",
  "api",
  "maxRefs",
  "transparency",
  "sizes",
  "edit",
  "prompting",
  "sources",
  "unverified",
];
export const REQUIRED_PROMPTING_FIELDS = ["template", "refStyle", "dos", "donts"];

const BY_ID = new Map();
for (const p of IMAGE_MODEL_PROFILES) {
  BY_ID.set(p.id, p);
  for (const s of p.snapshots ?? []) BY_ID.set(s, p);
}
const ALIASES = new Map(
  IMAGE_MODEL_PROFILES.flatMap((p) => (p.aliases ?? []).map((a) => [a, p.id])),
);

/** An alias (a retired preview id, say) to the id the API takes today; any other id unchanged. */
export const canonicalModelId = (id) => ALIASES.get(id) ?? id;

/** The profile for a model id, snapshot or alias, or null when the harness has none. */
export function profileFor(model) {
  if (model == null) return null;
  return BY_ID.get(canonicalModelId(String(model))) ?? null;
}

/** Every OpenAI image model id the harness knows, dated snapshots included. */
export const openaiModelIds = () => OPENAI_PROFILES.flatMap((p) => [p.id, ...(p.snapshots ?? [])]);

/** Ids (snapshots included) whose provider returns real alpha, for one backend. */
export const nativeAlphaIds = (backend) =>
  IMAGE_MODEL_PROFILES.filter(
    (p) => p.transparency === "native-alpha" && p.backend === backend,
  ).flatMap((p) => [p.id, ...(p.snapshots ?? [])]);

/**
 * Why an OpenAI model (or its snapshot) can no longer be asked for, or null. Its profile and prices stay
 * for old records; every request path refuses with this text, before a quote.
 */
export function retiredReason(model) {
  const { from, use: [first, ...rest] = [] } = profileFor(model)?.retired ?? {};
  return from
    ? `${model} can't be used any more: OpenAI shuts it down on ${from}. Use ${first} (the default), ${rest.join(" or ")}. Prices and quality names differ, so check the new quote`
    : null;
}

/** id (snapshots included) -> the quality tiers an openai model accepts. Retired models have none. */
export function openaiQualityTiers() {
  const out = {};
  for (const p of OPENAI_PROFILES.filter((o) => !o.retired))
    for (const id of [p.id, ...(p.snapshots ?? [])]) out[id] = p.qualities;
  return out;
}

/**
 * Refuse, before any spend, a retired model and what the profile says the model cannot take: more
 * refs than its cap, or a size outside its list. A model with no profile passes untouched — the transport's own
 * checks (and the price gate) still apply to it.
 */
export function assertModelRequest({ model, size, refs } = {}) {
  const p = profileFor(model);
  if (!p) return;
  if (p.retired) throw new Error(retiredReason(model));
  const n = refs?.length ?? 0;
  if (n > p.maxRefs)
    throw new Error(`${p.id} accepts at most ${p.maxRefs} reference images (got ${n})`);
  if (size != null && !p.sizes.includes(size))
    throw new Error(`${p.id} does not take size ${size}; use ${p.sizes.join(" | ")}`);
}

// How a prompt names its references, per the provider's own guide: OpenAI asks for numbered inputs
// with a stated role; the Gemini path has always led with a role list.
export function refPreambleFor(refs, model) {
  if (!refs?.length) return "";
  if (profileFor(model)?.prompting.refStyle === "numbered-roles")
    return `${refs.map((r, i) => `Image ${i + 1} is the ${r.role} reference`).join("; ")}. `;
  return `Using the reference images (${refs.map((r, i) => `image ${i + 1}: ${r.role}`).join(", ")}), `;
}

/** The prompting guidance for a model (template, ref style, phrasing, do's and don'ts), or null. */
export const promptingFor = (model) => profileFor(model)?.prompting ?? null;
