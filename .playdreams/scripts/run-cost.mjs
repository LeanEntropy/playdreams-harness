import "./lib/script-run.mjs";
import { pathToFileURL } from "node:url";

// Deterministic LLM-token cost estimate for run-log's `estimatedCostUsd`.
// NOTE: cost-ledger.mjs prices IMAGE generation (provider/size/quality), not LLM
// tokens — so the per-token pricing lives here, keyed by the model-router tiers
// (fable/opus/sonnet/haiku). Full model ids (claude-opus-*, claude-fable-*, …) map to a
// tier. Unknown models return 0 (so a number always exists; callers may flag it).
//
// LIST PRICES per MTok, platform.claude.com/docs/en/about-claude/pricing, read 2026-09-05:
// Fable 5.1 $10/$50 · Opus 5 $5/$25 · Sonnet 5 $2/$10 · Haiku 4.5 $1/$5. The old opus row
// (15/75) was the retired Opus 4.1 price and fable had no row at all — every fable dispatch
// was costed as opus. This is a BASE-token estimate: run-log records no cache-read/write
// tokens (Fable 5.1 cache reads are 0.025x base, other models 0.1x). Re-check on every
// model release; the test pins these numbers on purpose so a drift is a red test, not a
// silent mis-report.
const TIER_PRICING = {
  fable: { inUsdPerMtok: 10, outUsdPerMtok: 50 },
  opus: { inUsdPerMtok: 5, outUsdPerMtok: 25 },
  sonnet: { inUsdPerMtok: 2, outUsdPerMtok: 10 },
  haiku: { inUsdPerMtok: 1, outUsdPerMtok: 5 },
};
// crude fallback when token counts aren't surfaced by the SDK: treat elapsed time
// as output generation at a flat rate. Deterministic; only used when tokens absent.
const DURATION_TOKENS_PER_SEC = 40;

export function tierOf(model) {
  const m = String(model ?? "").toLowerCase();
  if (Object.hasOwn(TIER_PRICING, m)) return m;
  // fable BEFORE opus: the tiers are review-strength peers in model-router.mjs, not price peers.
  if (/fable/.test(m)) return "fable";
  if (/opus/.test(m)) return "opus";
  if (/sonnet/.test(m)) return "sonnet";
  if (/haiku/.test(m)) return "haiku";
  return null;
}

export function estimateCostUsd({ model, inputTokens, outputTokens, durationMs } = {}) {
  const tier = tierOf(model);
  if (!tier) return 0;
  const p = TIER_PRICING[tier];
  const inTok = Number(inputTokens) || 0;
  let outTok = Number(outputTokens) || 0;
  if (!inTok && !outTok && durationMs)
    outTok = (Number(durationMs) / 1000) * DURATION_TOKENS_PER_SEC;
  const cost = (inTok / 1e6) * p.inUsdPerMtok + (outTok / 1e6) * p.outUsdPerMtok;
  return Number.isFinite(cost) ? cost : 0;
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
