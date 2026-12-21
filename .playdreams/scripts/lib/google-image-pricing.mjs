// Google Gemini image pricing: the published rates (data) and the two calculations that read them.
// jen-config.mjs spreads GOOGLE_PER_IMAGE_USD and GOOGLE_ESTIMATE into PRICING, so PRICING stays
// the one table every quote and ledger row reads. Pure: no imports, no I/O.
//
// Rates: https://aistudio.google.com/docs/pricing (Standard, paid tier), checked 2026-12-09.
// perImageUsd is Google's listed 1K image-output figure; bySize holds the other tiers a model is
// offered at. tokenRates are USD per 1M tokens: input (text/image), text+thinking output, image
// output. Dimensions per tier: https://aistudio.google.com/docs/image-generation?generate-content=true
const rates = (inputPerMTok, textPerMTok, imagePerMTok) => ({
  inputPerMTok,
  textPerMTok,
  imagePerMTok,
});

export const GOOGLE_PER_IMAGE_USD = {
  // 2K output tier: 1,680 tokens = $0.0504 at every aspect ratio.
  "gemini-nano-banana-3": {
    perImageUsd: 0.0336,
    bySize: { "2048x2048": 0.0504, "1664x2496": 0.0504, "2496x1664": 0.0504 },
    tokenRates: rates(1.5, 7.5, 30),
  },
  "gemini-nano-banana-2.1": { perImageUsd: 0.0336, tokenRates: rates(1.5, 7.5, 30) },
  "gemini-3.1-flash-image": { perImageUsd: 0.067, tokenRates: rates(0.5, 3, 60) },
  "gemini-3.1-flash-lite-image": { perImageUsd: 0.0336, tokenRates: rates(0.25, 1.5, 30) },
  "gemini-3-pro-image": { perImageUsd: 0.134, tokenRates: rates(2, 12, 120) },
};

// What a quote adds on top of the image output, priced at each model's tokenRates. Google bills
// input and thinking tokens but publishes no typical count, so these are estimates: an input image
// is 1,120 tokens at Google's default media resolution (published). The 2026-12-09 live run on
// gemini-nano-banana-3 used 39-62 prompt tokens and 1,323-1,876 thinking tokens per image; the
// prompt figure leaves room for art direction, the thinking figure is that run's mean, rounded up.
// The ledger records the real figure from usageMetadata after each call.
export const GOOGLE_ESTIMATE = { promptTokens: 250, refImageTokens: 1120, thinkingTokens: 1600 };

const round6 = (usd) => Math.round(usd * 1e6) / 1e6;
const perTok = (count, perMTok) => (count * perMTok) / 1e6;

/** Google's listed image-output price for one image at `size`, or null when unpriced. */
export function googleImageUsd(entry, size) {
  return entry?.bySize?.[size] ?? entry?.perImageUsd ?? null;
}

/** One quoted total per image: image output + estimated input tokens + estimated thinking tokens. */
export function googleQuoteUsd(entry, size, { refCount = 0, estimate = GOOGLE_ESTIMATE } = {}) {
  const image = googleImageUsd(entry, size);
  if (image == null) return null;
  const r = entry.tokenRates;
  if (!r) return image;
  const inputTokens = estimate.promptTokens + refCount * estimate.refImageTokens;
  return round6(
    image + perTok(inputTokens, r.inputPerMTok) + perTok(estimate.thinkingTokens, r.textPerMTok),
  );
}

const modalityTokens = (details, modality) =>
  (details ?? [])
    .filter((d) => d?.modality === modality)
    .reduce((n, d) => n + (d.tokenCount ?? 0), 0);

/**
 * The billed cost of one call from its usageMetadata: every input token at the input rate, image
 * output tokens at the image rate, text output and thinking tokens at the text rate. Null when the
 * model has no token rates or the response carried no usage. Without a modality breakdown, all
 * candidate tokens are priced as image tokens (the higher rate), never as nothing.
 */
export function googleActualUsd(entry, usage) {
  const r = entry?.tokenRates;
  if (!r || !usage || typeof usage !== "object") return null;
  const input = (usage.promptTokenCount ?? 0) + (usage.toolUsePromptTokenCount ?? 0);
  const candidates = usage.candidatesTokenCount ?? 0;
  const details = usage.candidatesTokensDetails;
  const image = details?.length ? modalityTokens(details, "IMAGE") : candidates;
  const text = Math.max(0, candidates - image) + (usage.thoughtsTokenCount ?? 0);
  return round6(
    perTok(input, r.inputPerMTok) + perTok(image, r.imagePerMTok) + perTok(text, r.textPerMTok),
  );
}

// Perception requests set thinkingConfig.thinkingLevel. MEDIUM is above the measured maximum of the
// 2026-12-09 run (2,466); HIGH is provisional until a measured run replaces it.
export const THINKING_TOKENS_BY_LEVEL = Object.freeze({ MEDIUM: 2500, HIGH: 8000 });
// The model's documented output-token limit: the only derivable ceiling on billed output, NOT a
// provider-enforced spend cap (Google states none for thinking).
export const OUTPUT_TOKEN_LIMIT = 65536;
export const WORST_CASE_INPUT_TOKENS = 2000;
const IMAGE_TOKENS = { "1K": 1120, "2K": 1680 };

/** The estimate for one perception call at `tier` (1K | 2K) and thinking `level` (MEDIUM | HIGH). */
export function perceptionEstimateUsd(entry, tier, level, estimate = GOOGLE_ESTIMATE) {
  const image =
    tier === "2K" ? (entry?.bySize?.["2048x2048"] ?? null) : (entry?.perImageUsd ?? null);
  const r = entry?.tokenRates;
  const thinking = THINKING_TOKENS_BY_LEVEL[level];
  if (image == null || !r || thinking == null) return null;
  const input = estimate.promptTokens + estimate.refImageTokens;
  return round6(image + perTok(input, r.inputPerMTok) + perTok(thinking, r.textPerMTok));
}

/**
 * The derived worst case for one call: 2,000 input tokens, the image, and every other output token
 * up to the 65,536 limit at the text/thinking rate. Derived, not provider-enforced.
 */
export function worstCaseUsd(entry, tier) {
  const r = entry?.tokenRates;
  const imageTokens = IMAGE_TOKENS[tier];
  if (!r || imageTokens == null) return null;
  return round6(
    perTok(WORST_CASE_INPUT_TOKENS, r.inputPerMTok) +
      perTok(imageTokens, r.imagePerMTok) +
      perTok(OUTPUT_TOKEN_LIMIT - imageTokens, r.textPerMTok),
  );
}
