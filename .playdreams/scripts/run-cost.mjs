import "./lib/script-run.mjs";
import { pathToFileURL } from "node:url";

// Deterministic LLM-token cost estimate for run-log's `estimatedCostUsd`.
// NOTE: cost-ledger.mjs prices IMAGE generation (provider/size/quality), not LLM
// tokens — so the per-token pricing lives here, keyed by model FAMILY (fable/opus/sonnet/haiku,
// the model-router tiers). Any id of a family (claude-opus-5-5, claude-opus-5-6, a future 6.x)
// prices as that family, so a new release needs no edit here. An unknown model is UNPRICED:
// estimateCost() says so ({ priced: false, usd: null }); estimateCostUsd() keeps its number
// contract (0) for existing callers, and log-dispatch records `costUnpriced` instead of $0.
//
// LIST PRICES per MTok, VERIFIED 2026-12-22 at platform.claude.com/docs/en/about-claude/pricing
// (the claude-api skill's model table, cached 2026-11-03, agrees for every model it lists):
// Fable 5.2 $8/$40 · Opus 5.6 and Opus 5.5 $4/$20 · Sonnet 5.6 and Sonnet 5.5 $2/$10 ·
// Haiku 5.5 $0.10/$0.50 for prompts up to 100K tokens ($0.50/$2.50 above — not applied: run-log
// tokens are per dispatch, summed over many requests, so the per-request threshold is unknowable).
// This is a BASE-token estimate: run-log records no cache-read/write split (cache reads are 0.05x
// base on Opus/Sonnet 5.5+, 0.025x on Fable 5.1+, 0.1x elsewhere). Re-check on every model
// release; the test pins these numbers on purpose so a drift is a red test, not a silent mis-report.
const FAMILY_PRICING = {
  fable: { inUsdPerMtok: 8, outUsdPerMtok: 40 },
  opus: { inUsdPerMtok: 4, outUsdPerMtok: 20 },
  sonnet: { inUsdPerMtok: 2, outUsdPerMtok: 10 },
  haiku: { inUsdPerMtok: 0.1, outUsdPerMtok: 0.5 },
};
// OPTIONAL per-version override, "<family>-<major>.<minor>" -> { inUsdPerMtok, outUsdPerMtok }, for a
// version whose list price differs from its family's (e.g. an older one). Data only; none needed now.
const VERSION_PRICING = {};
// crude fallback when token counts aren't surfaced by the SDK: treat elapsed time
// as output generation at a flat rate. Deterministic; only used when tokens absent.
const DURATION_TOKENS_PER_SEC = 40;

export function tierOf(model) {
  const m = String(model ?? "").toLowerCase();
  if (Object.hasOwn(FAMILY_PRICING, m)) return m;
  // fable BEFORE opus: the tiers are review-strength peers in model-router.mjs, not price peers.
  if (/fable/.test(m)) return "fable";
  if (/opus/.test(m)) return "opus";
  if (/sonnet/.test(m)) return "sonnet";
  if (/haiku/.test(m)) return "haiku";
  return null;
}

// "<family>-<major>.<minor>" from an id like claude-opus-5-6 / opus-5.6, else null.
function versionKey(model, family) {
  const m = new RegExp(`${family}-(\\d+)(?:[.-](\\d{1,2}))?(?=$|[-@:[])`).exec(
    String(model ?? "").toLowerCase(),
  );
  return m ? `${family}-${m[1]}.${m[2] ?? 0}` : null;
}

// -> { family, inUsdPerMtok, outUsdPerMtok } or null when the model is unpriced.
export function priceFor(model) {
  const family = tierOf(model);
  if (!family) return null;
  const ver = versionKey(model, family);
  const p =
    ver && Object.hasOwn(VERSION_PRICING, ver) ? VERSION_PRICING[ver] : FAMILY_PRICING[family];
  return { family, ...p };
}

// -> { priced: true, family, usd } or { priced: false, family: null, usd: null } (never a silent $0).
export function estimateCost({ model, inputTokens, outputTokens, durationMs } = {}) {
  const p = priceFor(model);
  if (!p) return { priced: false, family: null, usd: null };
  const inTok = Number(inputTokens) || 0;
  let outTok = Number(outputTokens) || 0;
  if (!inTok && !outTok && durationMs)
    outTok = (Number(durationMs) / 1000) * DURATION_TOKENS_PER_SEC;
  const cost = (inTok / 1e6) * p.inUsdPerMtok + (outTok / 1e6) * p.outUsdPerMtok;
  return { priced: true, family: p.family, usd: Number.isFinite(cost) ? cost : 0 };
}

// The number-only contract (0 for an unknown model). Prefer estimateCost() where unpriced matters.
export function estimateCostUsd(args = {}) {
  return estimateCost(args).usd ?? 0;
}

// CLI: node run-cost.mjs --model sonnet --inputTokens 1000 --outputTokens 500
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const c = estimateCostUsd({
    model: flag("model"),
    inputTokens: flag("inputTokens") !== undefined ? Number(flag("inputTokens")) : undefined,
    outputTokens: flag("outputTokens") !== undefined ? Number(flag("outputTokens")) : undefined,
    durationMs: flag("durationMs") !== undefined ? Number(flag("durationMs")) : undefined,
  });
  console.log(c.toFixed(6));
}
