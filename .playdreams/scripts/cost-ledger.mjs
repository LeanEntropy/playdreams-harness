import "./lib/script-run.mjs";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import {
  DEFAULT_OPENAI_IMAGE_MODEL,
  MEASURED_PRICING,
  OPENAI_IMAGE_MODEL_IDS,
  PROVISIONAL_PRICING,
} from "./jen-config.mjs";
import {
  googleImageUsd,
  googleQuoteUsd,
  perceptionEstimateUsd,
} from "./lib/google-image-pricing.mjs";
import { openaiCellUsd } from "./lib/openai-image-pricing.mjs";
import { COST_OUTCOMES, coerceEnum } from "./lib/telemetry-enums.mjs";
import { newEventId } from "./lib/telemetry-ids.mjs";
import { COST_LEDGER } from "./paths.mjs";

export const COST_PATH = COST_LEDGER;
// Coded image-gen failure modes (deterministic — the generate path already knows
// which fired). Lets --art report failure RATE per provider/model by reason, and
// `assetKey`+`attempt` let it count iteration DEPTH per asset (the 3-strike loop).
export const FAIL_REASONS = [
  "empty-output",
  "timeout",
  "format-mismatch",
  "api-error",
  "transparency-bleed",
  "canvas-mismatch",
  "other",
];

// Map a generation error/notes string to a coded failReason. Deterministic; used by
// jen-generate at write time AND by the --art report to backfill historical rows
// that have `notes` but no `failReason`. Order matters (most specific first).
export function classifyFailure(message) {
  const m = String(message ?? "").toLowerCase();
  if (/timed out|timeout/.test(m)) return "timeout";
  if (/no output\.image|no image|text-only|empty/.test(m)) return "empty-output";
  if (/not a png|png file|jpeg|wrong format|format/.test(m)) return "format-mismatch";
  if (/\b[45]\d\d\b|aierror|http|unauthorized|forbidden|rate.?limit|\berror \d{3,4}\b/.test(m))
    return "api-error";
  return "other";
}

// Whether a provider/model/size/quality combo resolves to a real price in `pricing` — the SAME
// cells estimateCost reads, so a gap here is exactly a gap there. runcomfy is a flat per-image rate
// and comfyui-local is genuinely free by design, so both are always "known": a missing entry for
// either is a config gap, not an unpriced-model gap. Used as a pre-spend gate (jen-generate-cli's
// runBatch) so an OpenAI/Google model absent from the table BLOCKS the spend instead of silently
// billing $0 — a spend the monthly budget gate cannot see is worse than one it estimates wrong.
// backend -> cost provider. Lives HERE, beside the pricing that consumes it, and is imported by both
// generate() and the CLI's price gate: two copies of this mapping is how a new backend gets costed
// as openai in one place and dispatched somewhere else in the other.
export const providerFor = (backend) =>
  backend === "comfyui-local"
    ? "comfyui-local"
    : backend === "runcomfy"
      ? "runcomfy"
      : backend === "google"
        ? "google"
        : "openai";

export function priceKnown({ provider, model, size, quality, pricing = {} }) {
  // A RunComfy model priced per quality is known only at a quality its table has.
  if (provider === "runcomfy" && pricing[model]?.perQualityUsd)
    return pricing[model].perQualityUsd[quality] != null;
  if (provider === "runcomfy" || provider === "comfyui-local") return true;
  if (provider === "google") return googleImageUsd(pricing[model], size) != null;
  if (provider === "openai")
    return openaiCellUsd(pricing, model ?? DEFAULT_OPENAI_IMAGE_MODEL, size, quality) != null;
  return true; // an unrecognized provider isn't this gate's concern
}

// Whether a cell should report as "provisional" rather than "table". A POSITIVE membership test
// on PROVISIONAL_PRICING (and not yet promoted into MEASURED_PRICING) — never a provider-name or
// provider-shape special case. Takes only model/size/quality, no `provider`, so it is correct by
// construction for a provider nobody has written yet: unless a model is deliberately added to
// PROVISIONAL_PRICING, this always answers "table" for it, never "provisional" by default.
export function isProvisionalPriceCell(model, size, quality) {
  return (
    PROVISIONAL_PRICING[model]?.[size]?.[quality] != null &&
    MEASURED_PRICING[model]?.[size]?.[quality] == null
  );
}

// Cost AND the basis for it. FIVE bases, and the distinction is the whole point: "flat" and "table"
// are real prices, "provisional" is a real price COPIED from a related model because none has been
// measured for this one, "declared" is a figure the operator stated for a model the table cannot
// price, and "unknown" means NOBODY knows — in which case the cost is `null`, never 0.
//
// $0 used to be returned for an unpriced model, and that is not a cheap approximation, it is a
// FALSE one: the row entered the ledger weighing nothing, so the running total under-reported real
// money and every later budget check was wrong by that amount, compounding. A spend the ledger
// cannot represent must be recorded as unrepresentable — see overBudget, which refuses to pass a
// ledger containing one. `declaredUnitCostUsd` is how an operator makes an unpriced spend
// representable: state the per-image figure and it becomes ordinary, auditable data.
export function estimateCostDetailed({
  provider,
  model,
  size,
  quality,
  n = 1,
  pricing = {},
  declaredUnitCostUsd,
  refCount = 0,
  perception = null, // { tier, thinking }: a Nano Banana 3 perception request's own estimate
}) {
  // Flat-rate and genuinely-free providers: a missing entry is a config gap, not an unknown price.
  // A RunComfy model with its own published per-image price (e.g. FLUX.3 image-edit) bills at
  // that; every other RunComfy model at the flat rate.
  if (provider === "runcomfy" && !priceKnown({ provider, model, quality, pricing })) {
    if (declaredUnitCostUsd != null)
      return { estCostUsd: Number(declaredUnitCostUsd) * n, basis: "declared" };
    return { estCostUsd: null, basis: "unknown" };
  }
  if (provider === "runcomfy") {
    const own = pricing[model]?.perQualityUsd?.[quality] ?? pricing[model]?.perImageUsd;
    if (own != null) return { estCostUsd: own * n, basis: "table" };
    return { estCostUsd: (pricing.runcomfy?.perImageUsd ?? 0) * n, basis: "flat" };
  }
  if (provider === "comfyui-local") return { estCostUsd: 0, basis: "flat" };
  // ONE resolved model feeds BOTH the price lookup and the basis lookup below — a caller that
  // omits `model` must get the same answer to "what did this cost" and "how do we know" that an
  // explicit `model: DEFAULT_OPENAI_IMAGE_MODEL` caller gets, never two different fallbacks
  // disagreeing about which model they are describing.
  const resolvedModel = model ?? DEFAULT_OPENAI_IMAGE_MODEL;
  const cell =
    provider === "google" && perception
      ? perceptionEstimateUsd(
          pricing[model],
          perception.tier,
          perception.thinking,
          pricing.googleEstimate,
        )
      : provider === "google"
        ? // One total per image: listed image output + estimated input and thinking tokens.
          googleQuoteUsd(pricing[model], size, {
            refCount,
            ...(pricing.googleEstimate ? { estimate: pricing.googleEstimate } : {}),
          })
        : // The provider-less form is a SHIPPED signature: callers pass a model id and omit provider.
          // Recognising the whole registry keeps every old caller working (the retired gpt-image-2 included) and
          // extends the same courtesy to the new ids, instead of quietly returning null and making
          // overBudget() fail closed on a ledger that was fine.
          provider === "openai" || OPENAI_IMAGE_MODEL_IDS.includes(model)
          ? openaiCellUsd(pricing, resolvedModel, size, quality)
          : undefined;
  const what = provider === "google" ? String(model) : `${resolvedModel}/${size}/${quality}`;
  // A copied figure buys usability, not confidence. Stamping it "table" would let a large batch be
  // estimated at a number nobody measured while overBudget() waved it through — so the row says
  // so. isProvisionalPriceCell is a registry membership test on model/size/quality alone, so a
  // google (or any future non-openai) price never gets swept in by a provider-name coincidence.
  if (cell != null)
    return {
      estCostUsd: cell * n,
      basis: isProvisionalPriceCell(resolvedModel, size, quality) ? "provisional" : "table",
    };
  if (declaredUnitCostUsd != null)
    return { estCostUsd: Number(declaredUnitCostUsd) * n, basis: "declared" };
  console.error(
    `[cost] WARNING: no pricing for ${what} — cost recorded as UNKNOWN, not $0. Add it to PRICING in jen-config.mjs, or state the expected per-image cost with --allow-unpriced-spend <usd>.`,
  );
  return { estCostUsd: null, basis: "unknown" };
}

// Back-compat scalar view. Returns null when the cost is unknown — callers that add it to a total
// must handle that rather than coercing it to 0.
export function estimateCost(args) {
  return estimateCostDetailed(args).estCostUsd;
}

export function makeCostEntry(e, now = () => new Date().toISOString()) {
  // An unknown outcome is kept as `other` + a capped `note` with the raw value (plan 1.6): a spend
  // row must never be lost to a vocabulary slip. A MISSING outcome is still a caller bug.
  if (e.outcome === undefined || e.outcome === null || e.outcome === "")
    throw new Error("Invalid outcome: (missing)");
  const { outcome, note } = coerceEnum(
    { outcome: e.outcome, note: e.note },
    "outcome",
    COST_OUTCOMES,
  );
  const entry = {
    ts: now(),
    provider: e.provider,
    model: e.model ?? "",
    operation: e.operation ?? "generate",
    size: e.size ?? "",
    quality: e.quality ?? "",
    n: e.n ?? 1,
    hadRefs: e.hadRefs ?? false,
    // `null`, never 0, when the cost is unknown — 0 is a claim about money that was never true.
    estCostUsd: e.estCostUsd ?? null,
    actualCostUsd: e.actualCostUsd ?? null,
    payloadRef: e.payloadRef ?? "",
    outcome,
    notes: e.notes ?? "",
  };
  if (note) entry.note = note;
  // Iteration/diagnostic fields (spread only when set, so pre-existing rows stay
  // byte-identical and old readers are unaffected). `assetKey` groups attempts at
  // one asset; `attempt` is the strike number; `failReason` codes a fail/partial.
  if (e.assetKey !== undefined) entry.assetKey = String(e.assetKey);
  if (e.attempt !== undefined) entry.attempt = Number(e.attempt);
  // The prompt that produced the image. Two readers depend on it and both were reading a
  // field nothing wrote: the Companion gallery captions an image with it, and taste memory
  // replays the APPROVED one back into the next generation of the same assetKey. Bounded —
  // this is a caption and a style hint, not a transcript.
  if (e.prompt !== undefined && e.prompt !== "") entry.prompt = String(e.prompt).slice(0, 300);
  // Written only when it is not the ordinary priced case, so pre-existing rows stay byte-identical.
  if (e.costBasis !== undefined && e.costBasis !== "table") entry.costBasis = String(e.costBasis);
  if (e.failReason !== undefined && e.failReason !== "")
    entry.failReason = FAIL_REASONS.includes(e.failReason) ? e.failReason : "other";
  return entry;
}

export function appendCost(e, path = COST_PATH, now = () => new Date().toISOString()) {
  const entry = { ...makeCostEntry(e, now), eventId: e.eventId || newEventId() };
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(entry) + "\n");
  return entry;
}

export function readCosts(path = COST_PATH) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

const costOf = (r) => r.actualCostUsd ?? r.estCostUsd ?? 0;

// A row nobody can price: no actual cost recorded AND no estimate. Distinct from a row that cost 0.
export const hasUnknownCost = (r) => r.actualCostUsd == null && r.estCostUsd == null;

// totalUsd is the total of what IS known. `unknownCount` is why that total may be an understatement
// — reported beside it rather than folded into it, so the number is never quietly wrong.
// One charge, one count: a row carrying a `chargeId` (a Sprite Studio ledger charge,
// lib/telemetry-studio.mjs) counts once however often it appears; rows without one pass through.
export function distinctCharges(rows) {
  const seen = new Set();
  return rows.filter((r) => {
    if (!r?.chargeId) return true;
    if (seen.has(r.chargeId)) return false;
    seen.add(r.chargeId);
    return true;
  });
}

export function summarizeCost(allRows) {
  const rows = distinctCharges(allRows);
  const byProvider = {};
  let totalUsd = 0;
  let unknownCount = 0;
  let provisionalCount = 0;
  for (const r of rows) {
    if (hasUnknownCost(r)) unknownCount++;
    // Counted separately from unknownCount because it is a different kind of doubt: a provisional
    // row HAS a number and IS in the total, but that number was copied from another model rather
    // than measured. Reported beside the total, never folded silently into it.
    if (r.costBasis === "provisional") provisionalCount++;
    const c = costOf(r);
    totalUsd += c;
    byProvider[r.provider] = (byProvider[r.provider] ?? 0) + c;
  }
  return { totalUsd, byProvider, count: rows.length, unknownCount, provisionalCount };
}

// FAIL-CLOSED on an unpriceable spend. One unknown row makes the total a lower bound, so "under
// budget" can no longer be asserted — and the honest answer to "may I spend more?" is no. To clear
// it: add the model to PRICING, then record what it actually cost on that row (actualCostUsd).
export function overBudget(rows, monthlyBudgetUsd) {
  if (rows.some(hasUnknownCost)) return true;
  return rows.reduce((a, r) => a + costOf(r), 0) >= monthlyBudgetUsd;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  if (process.argv.includes("--report")) {
    console.log(JSON.stringify(summarizeCost(readCosts()), null, 2));
  }
}
