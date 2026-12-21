// OpenAI GPT Image per-image prices, computed from OpenAI's OWN cost calculator. Pure, no imports.
//
// OpenAI bills GPT Image by the token ($30 per 1M image output tokens, every 2.x model) and
// publishes no flat per-image table for 2.5/2.6. The "Calculating costs" section of the image
// generation guide ships an official calculator (GptImageTokenCalculator) that turns model,
// quality and WxH into output tokens. This module is that calculator's formula, verbatim:
//
//   base   = BASE_TILES[family][quality]          (gpt-image-2: 16/48/96; 2.5/2.6: 16/24/48/64/96)
//   s      = base / (long edge / short edge);  d = round-half-to-even(s)
//   tokens = ceil(base * d * (2,000,000 + W*H) / 4,000,000)
//   2.6:     tokens = ceil(tokens * MULT_26[quality])   (low 4.2, medium 3.3, high/xhigh/max 1)
//   usd    = tokens * $30 / 1,000,000
//
// It reproduces OpenAI's published gpt-image-2 per-image table exactly (1024x1024: $0.006 /
// $0.053 / $0.211; 1024x1536: $0.005 / $0.041 / $0.165), and the same calculator documents custom
// WxH sizes, so a valid custom size is priced by the same formula. Output tokens only, as the
// calculator says: text and reference-image INPUT tokens and streaming partials are excluded.
// `auto` quality is NOT priced: the guide says its cost "depends on the generated image".
//
// Sources, checked 2026-12-09:
//   calculator + size rules: https://developers.openai.com/api/docs/guides/image-generation#calculating-costs
//     (component bundle https://developers.openai.com/_astro/GptImageTokenCalculator.react.CInWgHV9.js)
//   $30 / 1M image output tokens: https://developers.openai.com/api/docs/pricing
export const OPENAI_IMAGE_PRICING_SOURCES = {
  checked: "2026-12-09",
  calculator: "https://developers.openai.com/api/docs/guides/image-generation#calculating-costs",
  rates: "https://developers.openai.com/api/docs/pricing",
};

export const OUTPUT_USD_PER_MTOK = 30;
const TIERS_25 = { low: 16, medium: 24, high: 48, xhigh: 64, max: 96 };
const BASE_TILES = {
  "gpt-image-2": { low: 16, medium: 48, high: 96 },
  "gpt-image-2.5": TIERS_25,
  "gpt-image-2.6": TIERS_25,
};
const MULT_26 = { low: 4.2, medium: 3.3, high: 1, xhigh: 1, max: 1 };

// The calculator's own size rules: multiples of 16, 655,360..8,294,400 pixels, edge <= 3840,
// aspect <= 3:1. A size outside them is "Invalid size" there and unpriced here.
export function validCustomSize(w, h) {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) return false;
  const px = w * h;
  const long = Math.max(w, h);
  return (
    w % 16 === 0 &&
    h % 16 === 0 &&
    px >= 655360 &&
    px <= 8294400 &&
    long <= 3840 &&
    long / Math.min(w, h) <= 3
  );
}

/** Output tokens for one image, or null when the family/quality/size is not in the calculator. */
export function outputTokens(family, w, h, quality) {
  const base = BASE_TILES[family]?.[quality];
  if (base == null || !validCustomSize(w, h)) return null;
  const s = base / (Math.max(w, h) / Math.min(w, h));
  const c = Math.floor(s);
  const d = s - c === 0.5 ? c + (c % 2) : Math.round(s);
  const tokens = Math.ceil((base * d * (2e6 + w * h)) / 4e6);
  return family === "gpt-image-2.6" ? Math.ceil(tokens * MULT_26[quality]) : tokens;
}

/** USD per image for a "WxH" size string, or null when unpriced. */
export function perImageUsd(family, size, quality) {
  const m = /^(\d+)x(\d+)$/.exec(String(size ?? ""));
  if (!m) return null;
  const tokens = outputTokens(family, Number(m[1]), Number(m[2]), quality);
  return tokens == null ? null : Math.round(tokens * OUTPUT_USD_PER_MTOK) / 1e6;
}

// Which calculator family each OpenAI model id bills as (dated snapshots included).
export const OPENAI_PRICE_FAMILY = {
  "gpt-image-2": "gpt-image-2",
  "gpt-image-2-2026-04-21": "gpt-image-2",
  "gpt-image-2.5-flare": "gpt-image-2.5",
  "gpt-image-2.5-flare-2026-09-08": "gpt-image-2.5",
  "gpt-image-2.5-sunburst": "gpt-image-2.5",
  "gpt-image-2.5-sunburst-2026-09-08": "gpt-image-2.5",
  "gpt-image-2.6-sunburst": "gpt-image-2.6",
  "gpt-image-2.6-flare": "gpt-image-2.6",
};

const STANDARD_SIZES = ["1024x1024", "1024x1536", "1536x1024"];

/** The size x quality table for a family at the three standard sizes. */
export function standardTable(family) {
  const out = {};
  for (const size of STANDARD_SIZES) {
    out[size] = {};
    for (const q of Object.keys(BASE_TILES[family])) out[size][q] = perImageUsd(family, size, q);
  }
  return out;
}

/**
 * The per-image price of an OpenAI cell under `pricing`: the explicit table cell, else, for a model
 * the pricing maps to a calculator family (`pricing.openaiPriceFamily`), the calculator's figure for
 * a custom size. Reads only `pricing`, so an injected table with no family map prices no custom size.
 */
export function openaiCellUsd(pricing, model, size, quality) {
  const cell = pricing?.[model]?.[size]?.[quality];
  if (cell != null) return cell;
  const family = pricing?.openaiPriceFamily?.[model];
  return family ? (perImageUsd(family, size, quality) ?? undefined) : undefined;
}
