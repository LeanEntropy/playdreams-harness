// Native CLI for jen-generate — generate one asset or a batch from args/JSON, resolving
// backend/key/pricing from the single .env config (jen-config). Replaces the ad-hoc driver
// scripts Jen had to write+delete every art round. The reliability (retry/format/cost) lives
// in jen-generate.mjs; this is the thin batch + preflight wrapper. Pure fns are unit-tested.
//
//   node .playdreams/scripts/jen-generate-cli.mjs --prompt "a red dragon, idle" --out art/dragon.png
//   node .playdreams/scripts/jen-generate-cli.mjs --batch roster.json --probe
//   node .playdreams/scripts/jen-generate-cli.mjs --batch roster.json --probe-live   (spends 1 small image)
//   --background transparent|opaque overrides the asset-type default (sprite/character/item/vfx are
//   transparent; icon/background/everything else opaque). --transparency is an alias for transparent.
//   --output-format png|jpeg|webp (openai only; default png). Only png may pair with a transparent
//   background — the harness must decode the result to verify the alpha and crop the dead margins.
//   --allow-unpriced-spend <usd> spends on a model absent from PRICING (jen-config.mjs), recording
//   the stated per-image cost. Without it an unpriced model fails the item loudly; a spend nobody
//   can price is recorded as UNKNOWN, never $0, and then blocks the budget check until resolved.
//   (batch JSON: [{ "prompt": "...", "out": "art/x.png", "size": "1024x1536", "label": "x" }, ...])
//   Guards on every run (jen-generate-guards.mjs): quoted words the prompt calls text (a sign that
//   says "OPEN") are refused (render exact words with text-overlay; --allow-painted-text for
//   deliberate unreadable text); a
//   label naming a character with an identity sheet needs --character; every PNG written is graded
//   by jen-asset-qa and a hard failure fails the item (the file is kept for art-investigate).
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { cliTarget, cliWritePath } from "./art-write-root.mjs";
import { priceKnown, providerFor } from "./cost-ledger.mjs";
import { mimeForExt } from "./image-bytes.mjs";
import { canonicalModelId } from "./image-model-profiles.mjs";
import { enforceCharacterBaseline } from "./jen-character-sheet.mjs";
import { DEFAULT_OPENAI_IMAGE_MODEL, flatKeyColorFor, loadJenConfig } from "./jen-config.mjs";
import { generate } from "./jen-generate.mjs";
import { googleSizeFor } from "./jen-generate-gemini.mjs";
import {
  characterSheetNames,
  enforceCharacterRoute,
  enforcePaintedText,
  inferModelBackend,
  qaGenerated,
} from "./jen-generate-guards.mjs";
import { preparePerceptionItems } from "./jen-generate-perceive.mjs";
import { projectIdentity } from "./lib/art-project.mjs";
import { projectTempFile } from "./lib/project-tmp.mjs";
import { promptFamily, REF_ROLES } from "./prompt-recipes.mjs";
import { isRunComfyEditModel, RUNCOMFY_EDIT_MODELS } from "./runcomfy-models.mjs";
import { storeRoot } from "./sprite-studio-paths.mjs";
import { assertQuality, OUTPUT_FORMATS, QUALITY_TIERS } from "./transparency.mjs";

// Parse argv into a normalized plan. Pure (no fs): batch items are read by the CLI from batchPath.
export function parseGenerateArgs(argv) {
  const a = [...argv];
  const opts = {
    items: [],
    dryRun: false,
    batchPath: "",
    approveCost: false,
    probe: false,
    probeLive: false,
    artDirectionPath: "",
    noTaste: false,
  };
  const single = {};
  for (let i = 0; i < a.length; i++) {
    const v = a[i + 1];
    switch (a[i]) {
      case "--batch":
        opts.batchPath = v;
        i++;
        break;
      case "--prompt":
        single.prompt = v;
        i++;
        break;
      case "--out":
        single.outPath = v;
        i++;
        break;
      case "--backend":
        single.backend = v;
        i++;
        break;
      case "--size":
        single.size = v;
        i++;
        break;
      // A typo check only, against the union of every model's tiers — this parser does not yet know
      // which model will be used. It buys the exit-2 usage error; assertQuality in buildGenerateReq
      // makes the per-model judgement, on this path AND on the batch path.
      case "--quality":
        if (!QUALITY_TIERS.includes(v))
          throw new Error(`--quality must be one of ${QUALITY_TIERS.join("|")}; got "${v ?? ""}"`);
        single.quality = v;
        i++;
        break;
      case "--character":
        single.character = v;
        i++;
        break;
      // Deliberate unreadable in-world text only: exact words go through text-overlay.
      case "--allow-painted-text":
        single.allowPaintedText = true;
        break;
      case "--label":
        single.label = v;
        i++;
        break;
      case "--model":
        single.model = v;
        i++;
        break;
      case "--asset-type":
        single.assetType = v;
        i++;
        break;
      case "--seed":
        single.seed = Number(v);
        i++;
        break;
      case "--ref": {
        const idx = String(v ?? "").indexOf(":");
        const role = idx > 0 ? v.slice(0, idx) : "";
        const path = idx > 0 ? v.slice(idx + 1) : "";
        if (!REF_ROLES.includes(role) || !path)
          throw new Error(
            `--ref must be <role>:<path> with role in ${REF_ROLES.join("|")}; got "${v}"`,
          );
        if (!single.refs) single.refs = [];
        single.refs.push({ role, path });
        i++;
        break;
      }
      case "--perception": // an art-gen perception request file (jen-generate-perceive.mjs)
        single.perceptionPath = v;
        i++;
        break;
      case "--art-direction":
        opts.artDirectionPath = v;
        i++;
        break;
      // Three-state, because a boolean cannot express "let the recipe decide" AND "force opaque".
      // Validated at parse time so a typo fails before any spend. "auto" is deliberately rejected.
      case "--background":
        if (v !== "transparent" && v !== "opaque")
          throw new Error(`--background must be "transparent" or "opaque"; got "${v ?? ""}"`);
        single.background = v;
        i++;
        break;
      // openai's output_format. Validated at parse time exactly like --background: a typo must fail
      // before any spend. This validates the VOCABULARY only — whether the chosen format may pair
      // with a transparent background is resolved later, once the asset type has decided that.
      case "--output-format":
        if (!OUTPUT_FORMATS.includes(v))
          throw new Error(
            `--output-format must be one of ${OUTPUT_FORMATS.join("|")}; got "${v ?? ""}"`,
          );
        single.outputFormat = v;
        i++;
        break;
      case "--transparency": // legacy alias, kept working
        single.background = "transparent";
        single.transparency = true;
        break;
      case "--dry-run":
        opts.dryRun = true;
        break;
      // Ignore Jen's taste memory for this run: no "consistent with the previously approved look"
      // clause, whatever is stored. The escape hatch for a deliberate departure from the look that
      // was signed off — the art direction fingerprint cannot see an intent that is not yet written.
      case "--no-taste":
        opts.noTaste = true;
        break;
      case "--approve-cost":
        opts.approveCost = true;
        break;
      case "--probe":
        opts.probe = true;
        break;
      // Reachability + ONE minimal real generation (~1 small image of spend) so a stuck-but-reachable
      // backend fails in ~a minute instead of eating the whole retry budget. Implies --probe.
      case "--probe-live":
        opts.probe = true;
        opts.probeLive = true;
        break;
      // Opt-in to spend on a model absent from the PRICING table (jen-config.mjs), and it REQUIRES
      // the expected per-image cost in USD. A bare boolean was not enough: it let the call through
      // while the ledger still recorded $0, so the override silently corrupted the running total
      // instead of bypassing the gate once. Stating a figure makes the spend ordinary, auditable
      // data (costBasis "declared") and keeps the budget arithmetic sound. Default is still refuse.
      case "--allow-unpriced-spend": {
        const usd = Number(v);
        if (v == null || v === "" || !Number.isFinite(usd) || usd < 0)
          throw new Error(
            `--allow-unpriced-spend requires the expected per-image cost in USD (e.g. --allow-unpriced-spend 0.04); got "${v ?? ""}"`,
          );
        opts.declaredUnitCostUsd = usd;
        i++;
        break;
      }
      default:
        break;
    }
  }
  if (opts.batchPath) {
    // Items come from the FILE, so every per-item flag on the command line is inert. That has always
    // been true of --background/--asset-type/--model too; it only became visible with
    // --output-format. Silence was the bug: name the ignored flags so the caller does not believe a
    // setting was applied. Each has a batch-JSON key of the same name (background, assetType,
    // model, outputFormat, size, quality, seed) — set it there, per item.
    const ignored = Object.keys(single);
    if (ignored.length) opts.ignoredWithBatch = ignored;
    return opts;
  }
  if (!single.prompt || !single.outPath)
    throw new Error(
      "usage: jen-generate-cli.mjs --prompt <p> --out <path> [--backend b] [--size s] [--label l] [--character <name>] | --batch <file.json>",
    );
  opts.items = [single];
  return opts;
}

// Backends that actually SEND reference images: google as inline_data parts, openai as image[]
// multipart parts on /v1/images/edits. Anything else drops them, so the CLI says so out loud.
export const REF_CAPABLE_BACKENDS = ["google", "openai"];

// Read --ref files into base64 parts (google inline_data / openai image[] multipart), or warn + drop
// them for a backend with no ref plumbing at all — better than paying full price for a text-only
// result. Exported (not inlined in main) so the drop path is testable: it was not, and that is how
// the code silently kept dropping refs on openai after the edits transport became wirable.
// runcomfy is ref-capable per MODEL: its edit models (runcomfy-models.mjs) take refs, and a ref
// that is an https URL passes through untouched (RunComfy fetches it server-side).
export function resolveRefs(items, defaultBackend, deps = {}) {
  const { read = readFileSync, log = (m) => console.error(m), defaultModels = {} } = deps;
  return items.map((it) => {
    if (!it.refs?.length) return it;
    const backend = it.backend || defaultBackend;
    const model = it.model || defaultModels[backend];
    const runcomfyEdit = backend === "runcomfy" && isRunComfyEditModel(model);
    if (!REF_CAPABLE_BACKENDS.includes(backend) && !runcomfyEdit) {
      log(
        `[jen-generate] warning: --ref images are only used by the ${REF_CAPABLE_BACKENDS.join(" and ")} backends and runcomfy edit models (${Object.keys(RUNCOMFY_EDIT_MODELS).join(", ")}); ignored for ${backend}${model ? ` ${model}` : ""}.`,
      );
      const { refs, ...rest } = it;
      return rest;
    }
    return {
      ...it,
      refs: it.refs.map((r) =>
        runcomfyEdit && /^https?:\/\//i.test(r.path)
          ? { role: r.role, url: r.path }
          : {
              role: r.role,
              path: r.path, // the art registry names the ref file beside its stored blob
              mimeType: mimeForExt(r.path),
              base64: read(r.path).toString("base64"),
            },
      ),
    };
  });
}

export { mimeForExt }; // moved to image-bytes.mjs; re-exported for existing callers

// Merge one item spec with the resolved config into a generate() request.
export function buildGenerateReq(item, cfg) {
  const g = cfg.generation;
  const backend = item.backend || g.backend;
  const req = {
    backend,
    prompt: item.prompt,
    outPath: item.outPath,
    size: item.size || "1024x1024",
    quality: item.quality,
    label: item.label,
    seed: item.seed,
    assetType: item.assetType,
    n: item.n ?? 1,
    transparency: item.transparency,
    background: item.background,
    outputFormat: item.outputFormat,
    artDirection: item.artDirection,
    dryRun: item.dryRun,
    noTaste: item.noTaste,
    pricing: cfg.costLedger?.pricing ?? {},
  };
  if (backend === "runcomfy") {
    req.apiBase = g.runcomfy?.apiBase;
    req.model = item.model || g.runcomfy?.defaultModel;
    req.apiKey = cfg._resolved?.runcomfyKey || "";
    req.apiKeys = cfg._resolved?.runcomfyChain ?? []; // primary + spares: submit fails over
  } else if (backend === "openai") {
    req.model = item.model || g.gptImage2?.model;
    req.apiKey = cfg._resolved?.openaiKey || "";
    req.quality = item.quality || g.gptImage2?.characterDefaults?.quality;
  } else if (backend === "comfyui-local") {
    req.host = g.comfyuiLocal?.url;
    req.workflow = item.workflow;
  } else if (backend === "google") {
    req.apiBase = g.gemini?.apiBase;
    req.model = item.model || g.gemini?.model;
    req.apiKey = cfg._resolved?.geminiKey || "";
  }
  // A retired alias (a -preview id, say) is sent as the id the API takes today.
  if (req.model) req.model = canonicalModelId(req.model);
  // The shared portrait/landscape labels resolve to the Google model's own output size.
  if (backend === "google" && !item.perception) req.size = googleSizeFor(req.model, req.size);
  // Backend-independent: both ref-capable backends read it, and a backend that cannot send refs
  // never receives any (they are stripped, with a warning, before the request is built).
  if (item.refs) req.refs = item.refs;
  if (item.perception) req.perception = item.perception;
  // Resolved AFTER the branches, since promptFamily keys on the settled backend/model. The prompt
  // must name the color jen-remove-bg will strip, so it comes from the per-backend config entry.
  req.flatKeyColor = flatKeyColorFor(promptFamily(req), cfg);
  // The LAST point at which backend, model and quality are all settled, and the ONE point both
  // entry paths cross: a --batch item never passes through parseGenerateArgs (main() reads the JSON
  // off disk at line 457), so a roster with "quality": "maxx" would otherwise reach the API.
  assertQuality(req);
  return req;
}

// Decide the backend to actually use given health: healthy -> preferred; preferred down but an
// OpenAI key present -> fall back to the default OpenAI image model; otherwise -> degrade (caller
// goes deterministic).
export function chooseBackend({
  preferred,
  secretsPresent = {},
  probeOk = true,
  log = (m) => console.error(m),
}) {
  if (probeOk) return { backend: preferred, degraded: false, reason: "" };
  if (preferred !== "openai" && secretsPresent.openai) {
    // ANNOUNCE the switch here, at the decision: the user asked for one model and is getting
    // another one's output, and the two do not render refs or style the same way.
    const reason = `backend switched: asked for ${preferred}, using openai (${DEFAULT_OPENAI_IMAGE_MODEL}) — ${preferred} unreachable`;
    log(`[jen-generate] ${reason}`);
    return { backend: "openai", degraded: false, reason };
  }
  return {
    backend: null,
    degraded: true,
    reason: `${preferred} unreachable and no fallback backend — degrade to deterministic (recolor/asset-bank) and flag the user`,
  };
}

// Cheap reachability probe. Any non-5xx HTTP response means the infra is reachable (job-level
// transients are the generate() retry's job, not the probe's); a network/timeout error is down.
export async function probeReachable(
  backend,
  { fetch: _fetch = fetch, cfg, timeoutMs = 8000 } = {},
) {
  if (backend === "openai" || backend === "google") return { ok: true, reason: "" }; // gated on key presence, not network
  const sig =
    typeof AbortSignal !== "undefined" && AbortSignal.timeout
      ? { signal: AbortSignal.timeout(timeoutMs) }
      : {};
  try {
    if (backend === "comfyui-local") {
      const r = await _fetch(`${cfg.generation.comfyuiLocal.url}/system_stats`, sig);
      return { ok: r.status < 500, reason: r.status < 500 ? "" : `HTTP ${r.status}` };
    }
    const r = await _fetch(`${cfg.generation.runcomfy.apiBase}/models`, {
      headers: { Authorization: `Bearer ${cfg._resolved?.runcomfyKey ?? ""}` },
      ...sig,
    });
    return { ok: r.status < 500, reason: r.status < 500 ? "" : `HTTP ${r.status}` };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

// The smallest generation that still proves the MODEL produces an image, not just that the infra
// answers. Deliberately tiny + single-attempt + short-budget: the probe's job is a fast verdict.
export const LIVE_PROBE_SIZE = "512x512";
export const LIVE_PROBE_BUDGET_MS = 60000;

// Two-stage probe. Reachability tells you the endpoint answers; it does NOT tell you the model
// yields an image — a stuck queue returns 200 on /models while every job times out, which is how a
// dead backend once consumed the entire retry budget (~40 min) for zero output. `live: true` submits
// ONE minimal generation under LIVE_PROBE_BUDGET_MS, so that case fails in ~a minute. It costs one
// small image, so it is OPT-IN (`--probe-live`) and never the silent default; openai/google skip the
// live stage (single-shot request/response APIs — there is no queue to be stuck in).
export async function probeBackend(
  backend,
  {
    fetch: _fetch = fetch,
    cfg,
    timeoutMs = 8000,
    live = false,
    generate: _gen = generate,
    liveBudgetMs = LIVE_PROBE_BUDGET_MS,
    liveOutPath = "",
  } = {},
) {
  const reach = await probeReachable(backend, { fetch: _fetch, cfg, timeoutMs });
  if (!reach.ok || !live) return { ...reach, live: false };
  if (backend === "openai" || backend === "google") return { ...reach, live: false };
  const outPath =
    liveOutPath || projectTempFile(`jen-probe-${backend}-${Date.now()}-${process.pid}.png`);
  const req = {
    backend,
    prompt: "a single flat grey square on a white background",
    size: LIVE_PROBE_SIZE,
    outPath,
    n: 1,
    maxAttempts: 1,
    timeoutMs: liveBudgetMs,
    totalBudgetMs: liveBudgetMs,
    pricing: cfg?.costLedger?.pricing ?? {},
    ...(backend === "runcomfy"
      ? {
          apiBase: cfg?.generation?.runcomfy?.apiBase,
          model: cfg?.generation?.runcomfy?.defaultModel,
          apiKey: cfg?._resolved?.runcomfyKey ?? "",
          apiKeys: cfg?._resolved?.runcomfyChain ?? [],
        }
      : { host: cfg?.generation?.comfyuiLocal?.url }),
  };
  try {
    const r = await _gen(req, { fetch: _fetch });
    if (!r?.imagePath) return { ok: false, reason: "live probe returned no image", live: true };
    return { ok: true, reason: "", live: true, probePath: r.imagePath, estCostUsd: r.estCostUsd };
  } catch (e) {
    return { ok: false, reason: `live probe failed: ${e.message}`, live: true };
  }
}

// Run each item through generate(), continuing past failures, and summarize. Gates each item on
// priceKnown() FIRST, before ever calling generate() — a model absent from the pricing table fails
// the item loudly instead of being generated and then recorded at an unknown cost.
//
// SCOPE, stated plainly: this refusal is CLI-batch-only. `generate` is exported and probeBackend's
// live stage calls it directly, so neither passes through here. What IS universal is that no spend
// can be recorded as $0 when nobody can price it — generate() records it as UNKNOWN and overBudget
// then refuses to certify the ledger (cost-ledger.mjs). That is the property to rely on; this gate
// is the earlier, friendlier half of it, on the path an operator actually types.
export async function runBatch(items, cfg, deps = {}) {
  const {
    generate: _gen = generate,
    log = () => {},
    genDeps = {},
    declaredUnitCostUsd,
    qa = qaGenerated,
  } = deps;
  const results = [];
  for (const item of items) {
    const tag = item.label ?? item.outPath;
    // buildGenerateReq VALIDATES as well as builds (assertQuality), so it belongs inside the try:
    // one malformed item in a roster of forty must fail that item, not abandon the other thirty-nine.
    try {
      const req = buildGenerateReq(item, cfg);
      if (declaredUnitCostUsd != null) req.declaredUnitCostUsd = declaredUnitCostUsd;
      const provider = providerFor(req.backend);
      if (
        declaredUnitCostUsd == null &&
        !priceKnown({
          provider,
          model: req.model,
          size: req.size,
          quality: req.quality,
          pricing: req.pricing,
        })
      ) {
        const msg = `no pricing for ${req.model ?? provider}/${req.size}/${req.quality ?? ""} — refusing to spend on an unpriced model (add it to PRICING in jen-config.mjs, or state the expected per-image cost with --allow-unpriced-spend <usd>)`;
        results.push({ ok: false, label: item.label, error: msg });
        log(`[jen-generate] FAIL ${tag}: ${msg}`);
        continue;
      }
      const r = await _gen(req, genDeps);
      // Every written image is graded before it counts as ok; a failing one is kept for
      // art-investigate, never deleted.
      const q = r.success === false || req.perception ? null : qa(req, r.imagePath);
      if (q?.status === "fail") {
        const msg = `asset QA failed (kept at ${r.imagePath}; run art-investigate before any retry): ${q.reason}`;
        // The provider billed this image even though QA rejects it; when it reported the figure
        // (google usageMetadata) the item carries it, so the studio charges it instead of "unknown".
        const billing =
          r.actualCostUsd != null ? { billing: { status: "charged", usd: r.actualCostUsd } } : {};
        results.push({
          ok: false,
          label: item.label,
          outPath: r.imagePath,
          error: msg,
          ...billing,
        });
        log(`[jen-generate] FAIL ${tag}: ${msg}`);
        continue;
      }
      results.push({
        ok: r.success !== false,
        label: item.label,
        outPath: r.imagePath,
        estCostUsd: r.estCostUsd,
        // What the provider billed, when it reports it (google usageMetadata); the quote otherwise.
        ...(r.actualCostUsd != null ? { actualCostUsd: r.actualCostUsd } : {}),
        artId: r.artId,
        // The generator's early reject (a canvas-changing edit) rides on the item; still ok, no retry.
        ...(r.earlyReject ? { earlyReject: r.earlyReject } : {}),
      });
      if (r.provenanceError)
        console.error(
          `[art-registry] provenance NOT recorded for ${r.imagePath}: ${r.provenanceError}`,
        );
      log(
        `[jen-generate] ok  ${r.imagePath}${r.actualCostUsd != null ? ` (billed $${r.actualCostUsd.toFixed(4)})` : ""}${r.earlyReject ? ` (early reject: ${r.earlyReject.reason})` : ""}`,
      );
    } catch (e) {
      results.push({ ok: false, label: item.label, error: e.message });
      log(`[jen-generate] FAIL ${tag}: ${e.message}`);
    }
  }
  return {
    total: items.length,
    passed: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
  };
}

const keyPresentFor = (b, sp = {}) =>
  b === "comfyui-local"
    ? true
    : b === "openai"
      ? !!sp.openai
      : b === "google"
        ? !!sp.google
        : !!sp.runcomfy;

async function main() {
  let parsed;
  try {
    parsed = parseGenerateArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
    return;
  }

  const cfg = loadJenConfig(".");
  if (parsed.ignoredWithBatch)
    console.error(
      `[jen-generate] warning: --batch takes every per-item setting from the file, so these command-line flags are IGNORED: ${parsed.ignoredWithBatch.join(", ")}. Set them per item in the batch JSON instead.`,
    );
  let items = parsed.items;
  if (parsed.batchPath) {
    const raw = JSON.parse(readFileSync(parsed.batchPath, "utf8"));
    const arr = Array.isArray(raw) ? raw : (raw.items ?? []);
    items = arr.map((it) => ({ ...it, outPath: it.outPath ?? it.out }));
  }
  try {
    // Every --out lands in the cwd's checkout (art-write-root.mjs); the studio's own spawn writes
    // into its store's tmp, which is the one other place allowed.
    const target = cliTarget();
    const stores = [storeRoot(target.root), storeRoot(projectIdentity(target.root).home)];
    items = items.map((it) => ({ ...it, outPath: cliWritePath(it.outPath, { stores }) }));
  } catch (e) {
    console.error(`[jen-generate] ${e.code ?? "REFUSED"}: ${e.message}`);
    process.exit(2);
    return;
  }
  if (parsed.dryRun) items = items.map((it) => ({ ...it, dryRun: true }));
  if (parsed.noTaste) items = items.map((it) => ({ ...it, noTaste: true }));
  if (parsed.artDirectionPath) {
    const ad = JSON.parse(readFileSync(parsed.artDirectionPath, "utf8"));
    items = items.map((it) => ({ ...it, artDirection: it.artDirection ?? ad }));
  }
  try {
    items = enforceCharacterBaseline(items);
    items = enforceCharacterRoute(items, characterSheetNames("."));
    items = enforcePaintedText(items);
    items = inferModelBackend(items);
  } catch (e) {
    console.error(`[jen-generate] ${e.message}`);
    process.exit(2);
    return;
  }
  items = resolveRefs(items, cfg.generation.backend, {
    defaultModels: { runcomfy: cfg.generation.runcomfy?.defaultModel },
  });
  items = preparePerceptionItems(items); // after resolveRefs, which would re-read the source
  if (!items.length) {
    console.error("[jen-generate] no items to generate");
    process.exit(2);
    return;
  }

  // Preflight: pick a viable backend before burning the attempt budget. Skipped for --dry-run,
  // which only estimates cost and makes no backend call.
  const preferred = items[0].backend || cfg.generation.backend;
  if (!parsed.dryRun) {
    const sp = cfg.secretsPresent ?? {};
    const keyPresent = keyPresentFor(preferred, sp);
    const keyEnvHint =
      preferred === "openai"
        ? "OPENAI_API_KEY"
        : preferred === "google"
          ? "GEMINI_API_KEY"
          : "RUNCOMFY_TOKEN";
    if (!keyPresent)
      console.error(`[jen-generate] no API key for ${preferred} (set ${keyEnvHint} in .env)`);
    let networkOk = true;
    if (parsed.probe && keyPresent) {
      const p = await probeBackend(preferred, { cfg, live: parsed.probeLive });
      networkOk = p.ok;
      if (!p.ok)
        console.error(
          `[jen-generate] ${preferred} ${p.live ? "live probe" : "probe"} failed: ${p.reason}`,
        );
      else if (p.live)
        console.error(
          `[jen-generate] ${preferred} live probe ok (${LIVE_PROBE_SIZE}, est $${(p.estCostUsd ?? 0).toFixed(4)})`,
        );
    }
    const choice = chooseBackend({
      preferred,
      secretsPresent: sp,
      probeOk: keyPresent && networkOk,
    });
    if (choice.degraded) {
      console.error(`[jen-generate] ${choice.reason}`);
      process.exit(3);
      return;
    }
    // chooseBackend already announced the switch on stderr.
    if (choice.backend !== preferred)
      // a perception request never falls back: it is google-only
      items = items.map((it) => ({ ...it, backend: it.perception ? it.backend : choice.backend }));
  }

  const summary = await runBatch(items, cfg, {
    log: (m) => console.error(m),
    declaredUnitCostUsd: parsed.declaredUnitCostUsd,
  });
  console.log(JSON.stringify(summary.results, null, 2));
  console.error(`[jen-generate] ${summary.passed}/${summary.total} ok, ${summary.failed} failed`);
  process.exit(summary.failed ? 1 : 0);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main();
