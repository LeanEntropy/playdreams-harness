import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { openaiModelIds } from "./image-model-profiles.mjs";
import { loadEnvInto, parseEnvText } from "./lib/env-layers.mjs";
import { mainCheckoutRootFs } from "./lib/env-worktree.mjs";
import { GOOGLE_ESTIMATE, GOOGLE_PER_IMAGE_USD } from "./lib/google-image-pricing.mjs";
import { OPENAI_PRICE_FAMILY, standardTable } from "./lib/openai-image-pricing.mjs";
import { runcomfyTokenChain } from "./lib/runcomfy-tokens.mjs";
import { ART_ETHOS_CANONICAL, ART_ETHOS_OVERRIDE, COST_LEDGER } from "./paths.mjs";

// The magenta chroma-key "flat key" for transparency: image backends paint the background
// this exact color and jen-remove-bg keys it back out to alpha. It is a TWO-SIDED contract, so
// it is single-sourced here (config owns the derivation) and jen-remove-bg imports it.
export const FLAT_KEY_COLOR = "#FF00FF";

// The OpenAI image model the harness generates with when a caller names none. Single-sourced HERE,
// beside FLAT_KEY_COLOR, for the same reason: FOUR modules default it (transparency's
// hasNativeAlpha, jen-generate's shapeRequest, cost-ledger's pricing lookup, and this file's
// gptImage2 config entry), and a default that disagrees with itself is exactly how a request gets
// priced as one model and generated as another. jen-config is the lowest module in this import
// graph — only node builtins and paths.mjs — so every consumer reads it without a cycle.
export const DEFAULT_OPENAI_IMAGE_MODEL = "gpt-image-2.5-flare";

// The Gemini image API base: its one registered home (art-registry-coverage policy (a)).
export const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";

// Every OpenAI image model id the harness knows, dated snapshots included. A REGISTRY, and
// deliberately NOT the same thing as transparency.mjs's NATIVE_ALPHA_MODELS: "is this an OpenAI
// image model" (which the cost ledger asks when a legacy caller passes a model and no provider)
// and "does this model deliver native alpha" (which the request shaper asks) are two questions,
// and the next OpenAI model without native alpha must be able to answer them differently. A test
// asserts the alpha allowlist is a SUBSET of this registry, so neither can quietly outgrow the other.
// Derived from the per-model knowledge module (image-model-profiles.mjs), so a model added there
// is known here with no second edit.
export const OPENAI_IMAGE_MODEL_IDS = openaiModelIds();

// Which config entry owns the flat key for a prompt family. Both entries read the SHARED
// JEN_FLATKEY_COLOR env var today, but the per-backend shape lets them diverge — so resolve through
// the entry, never through the bare constant, or a backend override would be silently ignored by the
// prompt while jen-remove-bg still strips the overridden color. A family with no entry (sdxl) falls
// back to the shared generation-level value, never to the raw constant.
const FAMILY_FLAT_KEY_ENTRY = {
  "gpt-image-2": "gptImage2",
  "nano-banana": "gemini",
  flux: "runcomfy",
};

export function flatKeyColorFor(family, cfg) {
  const g = cfg?.generation;
  const entry = FAMILY_FLAT_KEY_ENTRY[family];
  return g?.[entry]?.flatKeyColor ?? g?.flatKeyColor ?? FLAT_KEY_COLOR;
}

// Jen's config — built from CODE DEFAULTS overlaid with the user-tunable `.env` vars. There is NO
// separate Jen config file: `.env` is the single configuration file for the whole harness. Fixed bits
// (the GPT-image pricing table, model IDs, API base URLs, ethos paths) are defaults, not user config.
// The returned shape is unchanged from the old `.jen/config.json`, so every consumer keeps working.

// Config LOADING lives in lib/env-layers.mjs — one resolver for the project .env, .env.local, the
// main checkout's pair, the publisher file and the OS env. These three exports are DEPRECATED
// one-line delegates, kept because installed projects' own tools import them.

/** @deprecated Use parseEnvText / resolveEnv (lib/env-layers.mjs). Fills only undefined keys. */
export function loadEnvFile(path, env = process.env) {
  if (!existsSync(path)) return;
  for (const [k, v] of Object.entries(parseEnvText(readFileSync(path, "utf8"))))
    if (env[k] === undefined) env[k] = v;
}

/** @deprecated Use mainCheckoutRootFs (lib/env-worktree.mjs). A `run` probe is still honoured. */
export function mainCheckoutRoot(cwd, run) {
  if (!run) return mainCheckoutRootFs(cwd);
  const common = run(cwd);
  if (!common) return null;
  return resolve(dirname(isAbsolute(common) ? common : join(cwd, common)));
}

/** @deprecated Use loadEnvInto (lib/env-layers.mjs): same shape, plus the publisher layer. */
export function loadEnvLocalWins(root, base = process.env, _files, mainRoot) {
  return loadEnvInto(root, base, mainRoot === undefined ? {} : { mainRoot });
}

const str = (env, k, d) => (env[k] !== undefined && env[k] !== "" ? env[k] : d);
const num = (env, k, d) => (env[k] !== undefined && env[k] !== "" ? Number(env[k]) : d);
const bool = (env, k, d) =>
  env[k] !== undefined && env[k] !== "" ? /^(1|true|yes|on)$/i.test(env[k]) : d;

// Fixed default pricing (not user config; update on a price change). USD per image.
//
// OpenAI bills GPT Image by the token and publishes per-image figures only through the official
// cost calculator in its image generation guide; lib/openai-image-pricing.mjs is that formula,
// with its sources and check date. Every OpenAI model id (2, 2.5, 2.6, dated snapshots) is priced
// from it at the three standard sizes, low..max; a valid custom WxH size is priced by the same
// formula through `openaiPriceFamily`. `auto` quality stays unpriced (its cost depends on the
// generated image), so a spend on it needs --allow-unpriced-spend.
//
// TWO tables, because two different claims are being made. MEASURED cells came from a real run
// whose reported token usage was read back; they win per CELL over the calculator. PROVISIONAL
// cells are figures COPIED from a related model because nothing official or measured exists; they
// report basis "provisional", never "table". It is empty now that the calculator prices every
// OpenAI model; the mechanism stays for the next model that ships without a price.
const GPT_IMAGE_2_PER_IMAGE_USD = {
  "1024x1024": { low: 0.006, medium: 0.053, high: 0.211 },
  "1024x1536": { low: 0.006, medium: 0.041, high: 0.165 },
  "1536x1024": { low: 0.006, medium: 0.041, high: 0.165 },
};

export const MEASURED_PER_IMAGE_USD = { "gpt-image-2": GPT_IMAGE_2_PER_IMAGE_USD };

const PROVISIONAL_PER_IMAGE_USD = {};

// The official calculator's cells, basis "table".
const OPENAI_CALCULATOR_PER_IMAGE_USD = Object.fromEntries(
  Object.entries(OPENAI_PRICE_FAMILY).map(([id, family]) => [id, standardTable(family)]),
);

// Per-cell merge, measured winning. One lookup table for every consumer; the basis question is
// answered separately by consulting MEASURED_PRICING, so the two can never disagree about a cell.
export function mergePerImagePricing(measured, provisional) {
  const out = {};
  for (const model of new Set([...Object.keys(measured), ...Object.keys(provisional)])) {
    out[model] = {};
    const sizes = new Set([
      ...Object.keys(measured[model] ?? {}),
      ...Object.keys(provisional[model] ?? {}),
    ]);
    for (const size of sizes)
      out[model][size] = {
        ...(provisional[model]?.[size] ?? {}),
        ...(measured[model]?.[size] ?? {}),
      };
  }
  return out;
}

// What cost-ledger consults to decide "table" vs "provisional". Exported separately from PRICING
// because PRICING answers "how much" and this answers "how do we know". A cell counts as
// provisional only when it is a POSITIVE match in this table (and not yet promoted into
// MEASURED_PRICING) — never derived from a provider's name, or the next provider added with its
// own pricing shape would fall through the same check and get its real, measured prices
// mislabelled provisional forever.
export const MEASURED_PRICING = MEASURED_PER_IMAGE_USD;
export const PROVISIONAL_PRICING = PROVISIONAL_PER_IMAGE_USD;

export const PRICING = {
  asOf: "2026-12-09",
  runcomfy: { perImageUsd: 0.03 },
  // Model id -> calculator family, so a valid custom size prices by the official formula.
  openaiPriceFamily: OPENAI_PRICE_FAMILY,
  ...mergePerImagePricing(
    MEASURED_PER_IMAGE_USD,
    mergePerImagePricing(OPENAI_CALCULATOR_PER_IMAGE_USD, PROVISIONAL_PER_IMAGE_USD),
  ),
  // Google: listed image prices per size + token rates, and the quote's token estimates
  // (lib/google-image-pricing.mjs, sourced there).
  ...GOOGLE_PER_IMAGE_USD,
  googleEstimate: GOOGLE_ESTIMATE,
  // RunComfy's published FLUX.3 image-edit price at resolution 1k (the resolution jen-generate
  // sends); extra reference images add no charge. Other RunComfy models bill at runcomfy.perImageUsd.
  "blackforestlabs/flux-3/image-edit": { perImageUsd: 0.055 },
  // RunComfy's published flat per-image rates for FLUX.2 dev (checked 2026-12-09):
  // https://www.runcomfy.com/models/blackforestlabs/flux-2-dev/text-to-image/api ($0.013) and
  // https://www.runcomfy.com/models/blackforestlabs/flux-2-dev/edit ($0.026).
  "blackforestlabs/flux-2/dev/text-to-image": { perImageUsd: 0.013 },
  "blackforestlabs/flux-2/dev/edit": { perImageUsd: 0.026 },
  // GPT-Image-2 through RunComfy at 1k, per quality (its API page, checked 2026-12-22).
  "openai/gpt-image-2/text-to-image": { perQualityUsd: { low: 0.02, medium: 0.059, high: 0.27 } },
};

// The full config object, from defaults + the user-tunable JEN_* / engine vars in `.env`.
export function buildConfig(env = process.env) {
  return {
    version: 2,
    generation: {
      backend: str(env, "JEN_DEFAULT_ART_TOOL", str(env, "JEN_BACKEND", "openai")),
      // The shared, env-resolved flat key. Per-backend entries may override it; families with no
      // entry (flux/runcomfy, sdxl) resolve HERE — never to the raw constant, or JEN_FLATKEY_COLOR
      // would paint one color while jen-remove-bg stripped another.
      flatKeyColor: str(env, "JEN_FLATKEY_COLOR", FLAT_KEY_COLOR),
      runcomfy: {
        apiKeyEnv: "RUNCOMFY_TOKEN",
        apiBase: "https://model-api.runcomfy.net/v1",
        defaultModel: "blackforestlabs/flux-2/dev/text-to-image",
        // FLUX has no native alpha, so it leans on the flat key harder than any other backend —
        // it gets the same per-backend override the others have, not just the shared default.
        transparencyStrategy: "flatkey",
        flatKeyColor: str(env, "JEN_FLATKEY_COLOR", FLAT_KEY_COLOR),
      },
      comfyuiLocal: { url: str(env, "JEN_COMFYUI_URL", "http://127.0.0.1:8000") },
      // Alibaba Cloud Model Studio: Wan 2.2 image-to-video for the Sprites page. The base defaults to
      // the international host; a workspace host (https://{WorkspaceId}.<region>.maas.aliyuncs.com)
      // goes in DASHSCOPE_API_BASE, in the same region as the key.
      dashscope: {
        apiKeyEnv: "DASHSCOPE_API_KEY",
        apiBase: str(env, "DASHSCOPE_API_BASE", "https://dashscope-intl.aliyuncs.com"),
      },
      gptImage2: {
        provider: "openai",
        apiKeyEnv: "OPENAI_API_KEY",
        // Flare, not Sunburst: identical per-token price, roughly half the latency, and art
        // generation is the iteration-heavy stage. Sunburst is an explicit --model opt-in for
        // low-iteration hero art, where a single image is the deliverable. Pin the previous
        // behaviour with --model gpt-image-2.
        model: DEFAULT_OPENAI_IMAGE_MODEL,
        // Every allowlisted GPT-image model carries NATIVE alpha (background:"transparent"); it is
        // not keyed. flatKeyColor stays only as the fallback for a non-allowlisted openai model id.
        transparencyStrategy: "native",
        flatKeyColor: str(env, "JEN_FLATKEY_COLOR", FLAT_KEY_COLOR),
        characterDefaults: { size: "1024x1536", quality: "high", n: 1 },
      },
      gemini: {
        provider: "google",
        apiKeyEnv: "GEMINI_API_KEY",
        model: str(env, "JEN_GEMINI_MODEL", "gemini-3-pro-image"),
        apiBase: GEMINI_API_BASE,
        transparencyStrategy: "flatkey",
        flatKeyColor: str(env, "JEN_FLATKEY_COLOR", FLAT_KEY_COLOR),
        characterDefaults: { size: "1024x1536" },
      },
    },
    figma: {
      enabled: bool(env, "JEN_FIGMA_ENABLED", false),
      patEnv: "FIGMA_PAT",
      fileKeys: {},
      fontFallback: str(env, "JEN_FIGMA_FONT", "Inter"),
      assetDir: str(env, "JEN_FIGMA_ASSET_DIR", "ui/figma"),
    },
    telegram: {
      enabled: bool(env, "JEN_TELEGRAM_ENABLED", false),
      botTokenEnv: "TELEGRAM_BOT_TOKEN",
      chatIdEnv: "TELEGRAM_CHAT_ID",
    },
    costLedger: {
      path: COST_LEDGER,
      currency: "USD",
      monthlyBudgetUsd: num(env, "JEN_MONTHLY_BUDGET_USD", 10.0),
      requireApprovalAboveUsd: num(env, "JEN_APPROVAL_ABOVE_USD", 0.5),
      pricing: PRICING,
    },
    ethos: { canonical: ART_ETHOS_CANONICAL, projectOverride: ART_ETHOS_OVERRIDE },
  };
}

const get = (env, name) => (name && env[name] ? env[name] : "");

export function resolveConfig(raw, env = process.env) {
  const g = raw.generation ?? {};
  const runcomfyChain = g.runcomfy?.apiKeyEnv
    ? runcomfyTokenChain(env, { primaryEnv: g.runcomfy.apiKeyEnv })
    : [];
  const _resolved = {
    // The primary RUNCOMFY_TOKEN, else the first spare set: the key a probe or a one-token caller
    // sends. Submits walk the whole chain (lib/runcomfy-tokens.mjs).
    runcomfyKey: runcomfyChain[0]?.key ?? "",
    runcomfyChain,
    openaiKey: get(env, g.gptImage2?.apiKeyEnv),
    geminiKey: get(env, g.gemini?.apiKeyEnv),
    dashscopeKey: get(env, g.dashscope?.apiKeyEnv),
    figmaPat: get(env, raw.figma?.patEnv),
    telegramToken: get(env, raw.telegram?.botTokenEnv),
    telegramChatId: get(env, raw.telegram?.chatIdEnv),
  };
  const secretsPresent = {
    runcomfy: runcomfyChain.length > 0, // ANY token in the chain makes the provider available
    openai: !!_resolved.openaiKey,
    google: !!_resolved.geminiKey,
    dashscope: !!_resolved.dashscopeKey,
    figma: !!_resolved.figmaPat,
    telegram: !!_resolved.telegramToken && !!_resolved.telegramChatId,
  };
  return { ...raw, _resolved, secretsPresent };
}

export function loadJenConfig(root = ".", env = process.env) {
  loadEnvInto(root, env);
  return resolveConfig(buildConfig(env), env);
}

export function resolveEthosPath(cfg, root = ".") {
  const override = join(root, cfg.ethos?.projectOverride ?? ART_ETHOS_OVERRIDE);
  if (existsSync(override)) return cfg.ethos.projectOverride;
  return cfg.ethos?.canonical ?? ART_ETHOS_CANONICAL;
}

// CLI guard — safe to run as `node jen-config.mjs`
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const cfg = loadJenConfig();
  console.log(
    JSON.stringify(
      {
        backend: cfg.generation.backend,
        secretsPresent: cfg.secretsPresent,
        ethos: resolveEthosPath(cfg),
      },
      null,
      2,
    ),
  );
}
