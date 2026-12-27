import { writeFile as _writeFile } from "node:fs/promises";
import { recordArt as _recordArt, generationRecord, recordRoot } from "./art-registry-record.mjs";
import {
  appendCost as _appendCost,
  classifyFailure,
  estimateCostDetailed,
  providerFor,
} from "./cost-ledger.mjs";
import { admitSpend, imageCount, trackBilling } from "./generator-spend.mjs";
import { writeImage } from "./image-bytes.mjs";
import { assertModelRequest, profileFor, promptingFor } from "./image-model-profiles.mjs";
import { DEFAULT_OPENAI_IMAGE_MODEL, PRICING } from "./jen-config.mjs";
import { geminiImagePart, shapeGeminiRequest } from "./jen-generate-gemini.mjs";
// The alpha rules live in ONE module (transparency.mjs) because they only work while they agree:
// which models deliver alpha, which formats carry it, which asset types want it, what defeats the
// request, and whether it actually arrived.
import { desloppify } from "./lib/desloppify.mjs";
import { canvasMismatch } from "./lib/edit-canvas.mjs";
import { googleActualUsd } from "./lib/google-image-pricing.mjs";
import { liveAttribution as _liveAttribution, attributionFields } from "./lib/persona-rev.mjs";
import { requestChain, submitWithFailover } from "./lib/runcomfy-tokens.mjs";
import {
  promptFamily,
  RECIPES,
  recipeClauseString,
  recipeFor,
  refPreamble,
  styleDescriptor,
  validateAssetType,
} from "./prompt-recipes.mjs";
import { appendRun as _appendRun } from "./run-log.mjs";
import {
  assertRunComfyRefs,
  isRunComfyEditModel,
  RUNCOMFY_GPT_IMAGE_2,
  runcomfyEditBody,
  runcomfyGptBody,
} from "./runcomfy-models.mjs";
import {
  ACCEPT_RECEIPT_ENV,
  classifyRunComfyResult,
  emitAcceptedLine,
  pollRunComfy,
} from "./runcomfy-poll.mjs";
import {
  lastApproved as _lastApproved,
  fingerprintArtDirection,
  readArtDirectionFingerprint,
} from "./taste-memory.mjs";
import { appendEvent as _appendEvent } from "./telemetry.mjs";
import {
  alphaStrategyFor,
  assertAlphaCapableFormat,
  finishNativeAlpha,
  hasGptImageParams,
  resolveBackground,
  warnBackdropLanguage,
} from "./transparency.mjs";

export { desloppify };

// Per-family prompt shaping. The natural-language families (gpt-image-2, flux) share the desloppify
// base (strip slop + inject palette + readability) PLUS a bounded style descriptor + asset-type recipe
// clauses. Other families (sdxl — banked; generic — unknown backend) return the bare desloppify base.
// assetType is validated for every family (fail fast on typos) but only applied for NL families.
export const NL_FAMILIES = new Set(["gpt-image-2", "flux", "nano-banana"]);

// Does the prompt path actually carry art direction for this model? TWO conditions, because either
// one failing is silent: the family must be natural-language (or shapePrompt returns the bare
// de-slopped base — no style descriptor, no recipe clauses), AND that family must own a non-empty
// recipe map (or the style descriptor still lands while every asset-type clause vanishes). A
// membership-only check passes the second case, which is exactly the one nobody would notice.
//
// Called per OpenAI request from shapeRequest, NOT at module load: jen-generate-cli.mjs imports
// this module statically, so a load-time throw would refuse to start runcomfy, google and
// comfyui-local runs as well. Blast radius belongs where the invariant does.
export function assertPromptCoverage(model, { families = NL_FAMILIES, recipes = RECIPES } = {}) {
  const family = promptFamily({ backend: "openai", model });
  if (!families.has(family))
    throw new Error(
      `openai model "${model}" resolves to prompt family "${family}", which is not in NL_FAMILIES — it would be prompted with no style descriptor and no asset-type recipe clauses; add that family to NL_FAMILIES`,
    );
  if (!recipes[family] || Object.keys(recipes[family]).length === 0)
    throw new Error(
      `openai model "${model}": prompt family "${family}" has no asset-type recipes in RECIPES — the style descriptor would be appended while framing, background, lighting and constraints were silently dropped; add a recipe map for that family`,
    );
}

// `alphaStrategy`/`flatKeyColor` reach the recipe because the BACKGROUND clause is what decides
// whether a transparency request survives: native alpha loses to any background the prompt
// describes, and a flat-key request needs the keyer's exact color named. The caller resolves the
// strategy via alphaStrategyFor — the same call shapeRequest makes. See recipeFor.
export function shapePrompt(
  prompt,
  {
    family = "generic",
    artDirection = {},
    assetType,
    alphaStrategy = "none",
    flatKeyColor,
    tasteBias = "",
    model,
  } = {},
) {
  validateAssetType(assetType);
  const base = desloppify(prompt, artDirection);
  if (!NL_FAMILIES.has(family)) return base;
  // The model's own guidance (image-model-profiles.mjs): its transparency phrasing and template.
  const guide = promptingFor(model);
  const transparencyPhrase = guide?.transparencyPhrase ?? undefined;
  const recipe = recipeFor(family, assetType, { alphaStrategy, flatKeyColor, transparencyPhrase });
  if (guide?.template === "labeled-sections")
    return labeledPrompt(base, artDirection, recipe, tasteBias);
  const extra = [styleDescriptor(artDirection), recipeClauseString(recipe), tasteBias].filter(
    Boolean,
  );
  return extra.length ? `${base}, ${extra.join(", ")}` : base;
}

// OpenAI's gpt-image-2.6 guide: "organize the prompt as scene, subject, details, and constraints,
// using labeled sections". Same clauses as the comma form, grouped; empty sections are omitted.
export function labeledPrompt(base, artDirection = {}, recipe = null, tasteBias = "") {
  const r = recipe ?? {};
  const sections = [
    ["Scene", r.background],
    ["Subject", [base, r.framing].filter(Boolean).join(", ")],
    ["Details", [styleDescriptor(artDirection), r.lighting, tasteBias].filter(Boolean).join(", ")],
    ["Constraints", r.constraints],
  ];
  return sections
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

// ADVISORY taste bias — the read end of Jen's taste memory. Given the approved exemplars
// for THIS asset key, return one bounded consistency clause. It steers a re-generation
// toward the look a human already signed off; it never replaces the caller's prompt, and
// an asset with no approval history gets nothing.
//
// RELEVANCE is a second condition, not just the key: the approval carries the art-direction
// fingerprint it was made under, and a bias from a SUPERSEDED direction is worse than none — it
// pulls the new look back toward the one that was deliberately replaced. Mismatch => no clause.
export function tasteClause(rows = [], { fingerprint = "" } = {}) {
  const row = rows.at(-1);
  const prev = String(row?.prompt ?? "").trim();
  if (!prev) return "";
  if (String(row?.artDirection ?? "") !== String(fingerprint ?? "")) return "";
  return `consistent with the previously approved look for this asset: ${prev.slice(0, 200)}`;
}

const SIZE_TO_RUNCOMFY = {
  "1024x1024": "square_hd",
  "1024x1536": "portrait_4_3",
  "1536x1024": "landscape_4_3",
};

// The only ref formats /v1/images/edits accepts, mapped to the extension the multipart part is
// named with (the API reads the part's declared type, but a plausible filename keeps logs readable).
const REF_MIME_TO_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
export const REF_LIMIT_OPENAI = 16;

// /v1/images/edits is multipart/form-data, NOT JSON: the same parameter VALUES as generations, plus
// one image[] binary part per reference. The caller must not set Content-Type — undici owns the
// multipart boundary and an explicit header would replace it with an unparseable one.
function openaiEditsForm(fields, refs) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, String(v));
  refs.forEach((r, i) => {
    const ext = REF_MIME_TO_EXT[r.mimeType] ?? "png";
    const file = new File([Buffer.from(r.base64, "base64")], `ref-${i}.${ext}`, {
      type: r.mimeType,
    });
    form.append("image[]", file);
  });
  return form;
}

// Preconditions the LIVE call enforces that are decidable WITHOUT a network — so a dry run can
// enforce them too. Kept here, called by both, because the previous arrangement (each runner
// throwing inline) is exactly what let --dry-run report success on a request the live call always
// refuses. Anything needing the network — a key being valid, a model existing, quota, whether the
// backend is up — is NOT here and a dry run genuinely cannot know it.
export function assertLiveReady(req) {
  // The model's own limits (image-model-profiles.mjs): its ref cap and its size list.
  assertModelRequest(req);
  if (req.backend === "comfyui-local" && !req.workflow)
    throw new Error(
      "comfyui-local requires a prebuilt workflow JSON (auto-builder deferred; use backend=runcomfy)",
    );
  // RunComfy refs are per MODEL: edit models take them (and require them), text-to-image models
  // refuse them rather than silently generating something unrelated at full cost.
  if (req.backend === "runcomfy") return assertRunComfyRefs(req);
  if (!req.refs?.length) return;
  // comfyui-local has no ref plumbing at all — neither a transport nor a field.
  if (req.backend === "comfyui-local")
    throw new Error(
      "comfyui-local takes no reference images — use backend=runcomfy with an edit model, openai or google",
    );
  if (req.backend !== "openai") return;
  // /v1/images/edits takes one image[] binary part per reference; GPT-image models cap at 16.
  if (req.refs.length > REF_LIMIT_OPENAI)
    throw new Error(
      `openai accepts at most ${REF_LIMIT_OPENAI} reference images (got ${req.refs.length})`,
    );
  for (const r of req.refs) {
    if (!r?.base64) throw new Error("openai reference image is missing base64 content");
    if (!REF_MIME_TO_EXT[r.mimeType])
      throw new Error(
        `openai reference image mimeType "${r.mimeType}" is not one of ${Object.keys(REF_MIME_TO_EXT).join(", ")}`,
      );
  }
}

export function shapeRequest(req) {
  const { backend } = req;
  if (backend === "runcomfy") {
    const preset = SIZE_TO_RUNCOMFY[req.size] ?? "square_hd";
    const edit = isRunComfyEditModel(req.model);
    const gpt = req.model === RUNCOMFY_GPT_IMAGE_2.id;
    const body = edit
      ? runcomfyEditBody(req, preset)
      : gpt
        ? runcomfyGptBody(req)
        : { prompt: req.prompt, image_size: preset, output_format: "png" };
    if (req.seed != null && !edit && !gpt) body.seed = req.seed;
    return {
      url: `${req.apiBase ?? "https://model-api.runcomfy.net/v1"}/models/${req.model}`,
      body,
      headers: { Authorization: `Bearer ${req.apiKey ?? ""}`, "Content-Type": "application/json" },
    };
  }
  if (backend === "openai") {
    const op = req.refs?.length ? "edits" : "generations";
    const model = req.model ?? DEFAULT_OPENAI_IMAGE_MODEL;
    // Fail this request, not the process: the prompt for THIS model must be able to carry the art
    // direction. Two cheap lookups; the error names the model and what is missing.
    assertPromptCoverage(model);
    // The SAME resolver the prompt path consults, so body and prompt cannot answer "is alpha native
    // here?" differently. Before the capability branch, so an invalid --background is always caught.
    const strategy = alphaStrategyFor({ ...req, model });
    const outputFormat = req.outputFormat ?? "png";
    // EVERY openai model, not just native-alpha ones: the rule is about what the harness can do with
    // the RESULT, and the flat-key path's keyer is PNG-only too. Below the capability branch this ran
    // for allowlisted models only, so others took a format the harness would never honour, silently.
    assertAlphaCapableFormat(strategy === "none" ? "opaque" : "transparent", outputFormat);
    // background/output_format are GPT-image parameters. A model id outside the GPT-image set 400s
    // on them, so send them ONLY for a model that has them. That set is wider than native alpha
    // (gpt-image-2 takes them but 400s on a transparent background; alphaStrategyFor keys it).
    // The field is DROPPED here, so warn rather than let the caller believe it was honoured.
    if (!hasGptImageParams({ backend, model })) {
      if (req.outputFormat && req.outputFormat !== "png")
        console.error(
          `[jen-generate] warning: --output-format ${req.outputFormat} is ignored for model "${model}" — output_format is a GPT-image parameter and this model would 400 on it. The API's own default applies.`,
        );
      const plain = { model, prompt: req.prompt, size: req.size ?? "1024x1024", n: req.n ?? 1 };
      return {
        url: `https://api.openai.com/v1/images/${op}`,
        ...(op === "edits" ? { form: openaiEditsForm(plain, req.refs) } : { body: plain }),
        headers: { Authorization: `Bearer ${req.apiKey ?? ""}` },
        op,
      };
    }
    const background = strategy === "native" ? "transparent" : "opaque";
    const body = {
      model,
      prompt: req.prompt,
      size: req.size ?? "1024x1024",
      quality: req.quality ?? "auto",
      n: req.n ?? 1,
      // gpt-image-2 supports NATIVE alpha (preview). Always EXPLICIT, never the API's "auto"
      // default: auto makes alpha nondeterministic, and a store icon must be reliably full-bleed.
      // Caution for prompt authors: prompt instructions OUTRANK this field — a prompt describing a
      // backdrop, scene or background color makes the model paint one (see warnBackdropLanguage).
      background,
      output_format: outputFormat,
    };
    return {
      url: `https://api.openai.com/v1/images/${op}`,
      // Same VALUES either way — only the transport differs, so edits and generations can never
      // drift on background/output_format/quality.
      ...(op === "edits" ? { form: openaiEditsForm(body, req.refs) } : { body }),
      headers: { Authorization: `Bearer ${req.apiKey ?? ""}` },
      op,
    };
  }
  if (backend === "google") return shapeGeminiRequest(req);
  if (backend === "comfyui-local") {
    return {
      url: `${req.host ?? "http://127.0.0.1:8000"}/prompt`,
      body: { prompt: req.workflow, client_id: req.clientId },
      headers: { "Content-Type": "application/json" },
    };
  }
  throw new Error(`Unknown backend: ${backend}`);
}

// DEPRECATED 2026-08-25 — sniffImageFormat and correctImagePath now live in image-bytes.mjs,
// which imports nothing. Import them from there. The re-export stands because an installed
// project that CUSTOMIZED jen-fetch-web.mjs keeps its own copy across an update (install-into.mjs
// classifies it "customized" and preserves it), and that copy still imports these two names from
// here — dropping the re-export would turn the next update into a missing-export SyntaxError at
// load. Safe to remove once no shipped or plausibly-customized consumer imports them from this
// module. Only these TWO: image-bytes.mjs also holds FMT_EXT and writeImage, but those were never
// exported from here, so nothing can be importing them and a re-export would only invent surface.
export { correctImagePath, sniffImageFormat } from "./image-bytes.mjs";

// The RunComfy read side (classify, poll, collect-by-id) lives in runcomfy-poll.mjs.
export { classifyRunComfyResult, pollRunComfy } from "./runcomfy-poll.mjs";

async function jsonOrThrow(res, what) {
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${what} failed: HTTP ${res.status} ${text.slice(0, 200)}`);
  }
  return res.json();
}

// ── RunComfy live: submit → poll → download URL → write bytes ──
// ONE paid submit, as the video path (video-providers/wan.mjs). Token failover (lib/runcomfy-tokens.mjs)
// happens only BEFORE acceptance, on 401/403/402/429. Once a request_id exists the job is never
// resubmitted — not on another slot, not on a retry: a failed, empty or timed-out job surfaces an
// error naming the request id and the slot, so the owner or Jen decides whether to pay again.
async function runRunComfy(req, prompt, deps) {
  const { fetch: _fetch, writeFile, sleep, clock = () => Date.now() } = deps;
  const apiBase = req.apiBase ?? "https://model-api.runcomfy.net/v1";
  const chain = requestChain(req);
  // Decidable refusals (refs on a text-to-image model, too many refs) fail before any submit.
  assertLiveReady(req);
  // The poll waits at most timeoutMs, capped by totalBudgetMs (a probe's whole budget).
  const timeoutMs = Math.max(1, Math.min(req.timeoutMs ?? 240000, req.totalBudgetMs ?? 360000));
  const sub = await submitWithFailover(chain, (key) => {
    const shaped = shapeRequest({ ...req, prompt, apiBase, apiKey: key });
    const init = { method: "POST", headers: shaped.headers, body: JSON.stringify(shaped.body) };
    return _fetch(shaped.url, init);
  });
  const slot = sub.slot;
  const submit = await jsonOrThrow(sub.res, `RunComfy submit (${slot} token)`);
  const requestId = submit?.request_id;
  if (!requestId)
    throw new Error(
      `RunComfy submit (${slot} token) returned HTTP ${sub.res.status} with no request_id; the request may have been charged and must be reconciled`,
    );
  // The receipt: the id goes to the caller the moment the provider accepts, BEFORE the poll, so a
  // crash from here on leaves it on disk (sprite-studio-jobs-collect.mjs collects by it). Never fatal.
  try {
    await deps.onAccepted?.({ backend: "runcomfy", requestId, tokenSlot: slot, apiBase });
  } catch (e) {
    console.error(`[jen-generate] could not record request ${requestId}: ${e.message}`);
  }
  const accepted = (reason) => {
    const e = new Error(
      `RunComfy request ${requestId} (${slot} token) was accepted and then failed: ${reason}. Not resubmitted — a new job is paid again; decide before retrying.`,
    );
    Object.assign(e, { requestId, tokenSlot: slot, accepted: true });
    return e;
  };
  const authHeaders = { Authorization: `Bearer ${chain[sub.index].key}` };
  let result;
  try {
    result = await pollRunComfy(requestId, {
      fetchStatus: async (id) =>
        jsonOrThrow(
          await _fetch(`${apiBase}/requests/${id}/status`, { headers: authHeaders }),
          "RunComfy status",
        ),
      fetchResult: async (id) =>
        jsonOrThrow(
          await _fetch(`${apiBase}/requests/${id}/result`, { headers: authHeaders }),
          "RunComfy result",
        ),
      sleep,
      clock,
      timeoutMs,
    });
  } catch (e) {
    throw accepted(e.message);
  }
  const verdict = classifyRunComfyResult(result);
  if (!verdict.ok) throw accepted(verdict.reason);
  const imgRes = await _fetch(verdict.image);
  if (!imgRes.ok) throw accepted(`image download failed: HTTP ${imgRes.status}`);
  const bytes = Buffer.from(await imgRes.arrayBuffer());
  const { path } = await writeImage(writeFile, req.outPath, bytes);
  return { imagePath: path, requestId, rawBytes: bytes, tokenSlot: slot };
}

// ── OpenAI live: gpt-image-2 returns base64 (not a URL) → decode → write ──
async function runOpenAI(req, prompt, deps) {
  const { fetch: _fetch, writeFile } = deps;
  const apiKey = req.apiKey ?? process.env.OPENAI_API_KEY ?? "";
  assertLiveReady(req);
  // Numbered, role-stated refs, as OpenAI's prompting guide asks (profiled models only).
  const text = profileFor(req.model) ? refPreamble(req.refs, req.model) + prompt : prompt;
  const shaped = shapeRequest({ ...req, prompt: text, apiKey });
  // The edits (refs) op is multipart: pass the FormData through untouched and let undici set the
  // Content-Type, boundary included. Only the generations op is JSON.
  const res = shaped.form
    ? await _fetch(shaped.url, { method: "POST", headers: shaped.headers, body: shaped.form })
    : await _fetch(shaped.url, {
        method: "POST",
        headers: { ...shaped.headers, "Content-Type": "application/json" },
        body: JSON.stringify(shaped.body),
      });
  const json = await jsonOrThrow(res, "OpenAI image generation");
  const b64 = json?.data?.[0]?.b64_json;
  if (!b64) throw new Error("OpenAI response has no data[0].b64_json");
  let bytes = Buffer.from(b64, "base64");
  const rawBytes = bytes; // as the model returned it, before the crop: what the canvas check reads
  // Native alpha: verify + crop the dead margins here, since nothing downstream will (the caller is
  // told NOT to run the keyer on native output, so this is the only place the crop can happen).
  if (req.alphaStrategy === "native")
    ({ bytes } = finishNativeAlpha(bytes, req.label ?? req.outPath));
  const { path } = await writeImage(writeFile, req.outPath, bytes);
  return {
    imagePath: path,
    requestId: json?.created != null ? String(json.created) : "",
    rawBytes,
    sentPrompt: text,
  };
}

// ── Google Gemini (Nano Banana) live: generateContent returns base64 inline_data → decode → write ──
async function runGemini(req, prompt, deps) {
  assertLiveReady(req);
  const { fetch: _fetch, writeFile } = deps;
  const apiKey = req.apiKey ?? process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY ?? "";
  const text = req.perception ? prompt : refPreamble(req.refs, req.model) + prompt;
  const shaped = shapeRequest({ ...req, prompt: text, apiKey });
  const res = await _fetch(shaped.url, {
    method: "POST",
    headers: shaped.headers,
    body: JSON.stringify(shaped.body),
  });
  const json = await jsonOrThrow(res, "Gemini image generation");
  const { data: b64, text: t } = geminiImagePart(json, req.perception);
  if (!b64) {
    const e = new Error(`Gemini returned no image${t ? ` (text: ${t.slice(0, 120)})` : ""}`);
    throw Object.assign(e, { usage: json?.usageMetadata ?? null }); // billed all the same
  }
  const rawBytes = Buffer.from(b64, "base64");
  let bytes = rawBytes;
  // Native alpha (Nano Banana 3): verify it arrived, clear the profile's haze floor and crop the
  // dead margins, as runOpenAI does.
  if (req.alphaStrategy === "native")
    ({ bytes } = finishNativeAlpha(bytes, req.label ?? req.outPath, {
      alphaFloor: profileFor(req.model)?.alphaFloor ?? 0,
    }));
  const { path } = await writeImage(writeFile, req.outPath, bytes);
  return {
    imagePath: path,
    requestId: json?.responseId != null ? String(json.responseId) : "",
    rawBytes,
    sentPrompt: text, // the exact text sent: ref preamble + shaped prompt (art registry D6)
    usage: json?.usageMetadata ?? null, // billed token counts: the ledger's actual cost
  };
}

// ── ComfyUI local: requires a prebuilt workflow JSON; submit → poll history → fetch view ──
async function runComfyUiLocal(req, prompt, deps) {
  const { fetch: _fetch, writeFile, sleep } = deps;
  assertLiveReady(req);
  const host = req.host ?? "http://127.0.0.1:8000";
  const shaped = shapeRequest({ ...req, prompt, host });
  const submitRes = await _fetch(shaped.url, {
    method: "POST",
    headers: shaped.headers,
    body: JSON.stringify(shaped.body),
  });
  const submit = await jsonOrThrow(submitRes, "ComfyUI submit");
  const promptId = submit.prompt_id;
  if (!promptId) throw new Error("ComfyUI submit returned no prompt_id");
  const timeoutMs = req.timeoutMs ?? 120000;
  const start = Date.now();
  let history;
  while (Date.now() - start < timeoutMs) {
    const histRes = await _fetch(`${host}/history/${promptId}`);
    const hist = await jsonOrThrow(histRes, "ComfyUI history");
    if (hist?.[promptId]) {
      history = hist[promptId];
      break;
    }
    await sleep(3000);
  }
  if (!history) throw new Error(`ComfyUI prompt ${promptId} timed out after ${timeoutMs}ms`);
  let img;
  for (const node of Object.values(history.outputs ?? {})) {
    if (node.images?.length) {
      img = node.images[0];
      break;
    }
  }
  if (!img) throw new Error("ComfyUI history has no image output");
  const params = new URLSearchParams({
    filename: img.filename,
    subfolder: img.subfolder ?? "",
    type: img.type ?? "output",
  });
  const viewRes = await _fetch(`${host}/view?${params.toString()}`);
  if (!viewRes.ok) throw new Error(`ComfyUI view failed: HTTP ${viewRes.status}`);
  const rawBytes = Buffer.from(await viewRes.arrayBuffer());
  const { path } = await writeImage(writeFile, req.outPath, rawBytes);
  return { imagePath: path, requestId: promptId, rawBytes };
}

// Tells a stubbed network (tests) from the real one; generator-spend.mjs uses it.
const NATIVE_FETCH = globalThis.fetch;

export async function generate(req, deps = {}) {
  const {
    fetch: _fetch = fetch,
    writeFile = _writeFile,
    appendCost = _appendCost,
    appendRun = _appendRun,
    appendTelemetry = _appendEvent,
    liveAttribution = _liveAttribution, // Jen's working revision (agent base/role-layer plan 10.2)
    recordArt = _recordArt, // provenance chokepoint (art-registry-record.mjs); never throws
    now = () => new Date().toISOString(),
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    clock = () => Date.now(), // ms wall clock — injectable so the poll budget is testable
    readTaste = _lastApproved,
    // The art direction in force NOW. Taken from the request when it carries one (the CLI resolves
    // --art-direction into it), else read from disk; injectable so the relevance rule is testable.
    tasteFingerprint = req.artDirection
      ? fingerprintArtDirection(req.artDirection)
      : readArtDirectionFingerprint(),
  } = deps;
  // Taste memory, scoped to THIS asset key AND its art direction; --no-taste turns it off for a run.
  const tasteKey = req.noTaste || req.perception ? "" : (req.assetKey ?? req.label);
  const tasteBias = tasteKey
    ? tasteClause(readTaste(tasteKey, 1), { fingerprint: tasteFingerprint })
    : "";
  // The RECIPE decides, the caller overrides (--background transparent|opaque). Resolved once here
  // so the prompt, the request body and the removal signal can never disagree.
  // A STRATEGY, not a boolean: "transparent" alone does not say which MECHANISM delivers it.
  const background = resolveBackground(req);
  const alphaStrategy = alphaStrategyFor(req); // "native" | "flat-key" | "none"
  const wantsAlpha = alphaStrategy !== "none";
  const prompt = req.perception
    ? req.prompt
    : shapePrompt(req.prompt, {
        family: promptFamily(req),
        artDirection: req.artDirection ?? {},
        assetType: req.assetType,
        alphaStrategy,
        // Per backend from the CLI (flatKeyColorFor), else recipeFor's configured shared key color.
        flatKeyColor: req.flatKeyColor,
        tasteBias,
        model: req.model,
      });
  const provider = providerFor(req.backend);
  const n = imageCount({ provider, n: req.n });
  // null when nothing can price it — recorded as UNKNOWN, never as $0 (see estimateCostDetailed).
  const { estCostUsd, basis: costBasis } = estimateCostDetailed({
    provider,
    model: req.model,
    size: req.size,
    quality: req.quality,
    n,
    pricing: req.pricing ?? {},
    declaredUnitCostUsd: req.declaredUnitCostUsd,
    refCount: req.refs?.length ?? 0,
    perception: req.perception,
  });
  // Post-hoc chroma key is for every backend WITHOUT native alpha — google/gemini, runcomfy/FLUX and
  // comfyui-local all paint a flat key and must be told to clean it up. Only a native-alpha model
  // (openai gpt-image-2.5/2.6, google Nano Banana 3) is exempt: it returns real alpha, and keying that would eat key-colored pixels of the
  // subject. Scoping this to google alone stranded FLUX with a keyed image and no cleanup signal.
  const needsBgRemoval = alphaStrategy === "flat-key";
  if (wantsAlpha) warnBackdropLanguage(req);
  // Backend gotcha: for a store ICON, google/gemini imposes a rounded sticker-mask + lossy JPG, which
  // fails the full-bleed no-alpha store requirement; openai/gpt-image yields a clean full-bleed PNG.
  // Steer the caller before burning the generation (a warning, not a hard block — they may know better).
  // Only the openai path carries output_format; runcomfy hardcodes png and google/comfyui-local have
  // no such field. Say so rather than let the caller believe the request was honoured.
  if (req.outputFormat && req.backend !== "openai")
    console.error(
      `[jen-generate] warning: --output-format ${req.outputFormat} is ignored on the ${req.backend} backend (it does not take an output_format); the backend's own format applies and the written extension follows the real bytes.`,
    );
  if (req.assetType === "icon" && req.backend === "google")
    console.error(
      "[jen-generate] warning: generating an ICON on the google/gemini backend — it bakes a rounded 'sticker' mask (transparent corners) and often returns lossy JPG, which fails the full-bleed no-alpha store icon requirement. Prefer --backend openai (gpt-image) for a clean edge-to-edge PNG.",
    );
  // Pin the resolved values so the runners cannot re-derive a different one (alphaStrategy: runOpenAI
  // asks the RESOLVER whether alpha was native, not the body it was handed).
  const liveReq = { ...req, background, alphaStrategy };
  if (req.dryRun) {
    // A dry run's ENTIRE job is the check before the spend, so it must reject exactly what the live
    // call rejects. Returning before any shaping reported success on requests the live call refuses
    // (jpeg/webp + transparent, an unknown backend) — a dry run that validates nothing reads as a
    // clean bill of health. shapeRequest is pure and is where those checks live: run, discard.
    shapeRequest({ ...liveReq, prompt });
    assertLiveReady(liveReq);
    return { imagePath: "", requestId: "", estCostUsd, success: true, needsBgRemoval };
  }

  // A spawned CLI (the studio's seam sets the env) reports the receipt on stderr; in process, the
  // caller's own onAccepted.
  const onAccepted =
    deps.onAccepted ?? (process.env[ACCEPT_RECEIPT_ENV] === "1" ? emitAcceptedLine : undefined);
  // THE CAP: nothing below reaches a paid provider unless the owner's limits admit it. Throws.
  const { model, size, quality, perception } = req;
  const settle = admitSpend(
    { provider, model, size, quality, n, refCount: req.refs?.length ?? 0, perception },
    { stubbed: _fetch !== NATIVE_FETCH },
  );
  const billing = trackBilling(_fetch);
  const liveDeps = { fetch: billing.fetch, writeFile, sleep, now, clock, onAccepted };
  // Google reports what it billed (usageMetadata): record that, not the quote.
  const billedUsd = (usage) =>
    provider === "google" ? googleActualUsd(PRICING[req.model], usage) : null;
  // One `art-iter` event per live attempt (plan 1.6): iteration depth per asset, centrally
  // countable. Best-effort — telemetry never fails a generation.
  const artIter = (outcome, extra = {}) => {
    try {
      appendTelemetry("art-iter", {
        assetKey: String(req.assetKey ?? req.label ?? ""),
        attempt: Number(req.attempt ?? 1),
        outcome,
        provider,
        model: req.model ?? "",
        ...extra,
        ...attributionFields(liveAttribution("jen")),
      });
    } catch {
      /* best-effort */
    }
  };
  let imagePath = req.outPath;
  let requestId = "";
  let mismatch = null;
  let out;
  try {
    if (req.backend === "runcomfy") out = await runRunComfy(liveReq, prompt, liveDeps);
    else if (req.backend === "comfyui-local")
      out = await runComfyUiLocal(liveReq, prompt, liveDeps);
    else if (req.backend === "google") out = await runGemini(liveReq, prompt, liveDeps);
    else out = await runOpenAI(liveReq, prompt, liveDeps);
    imagePath = out.imagePath;
    requestId = out.requestId;
    // An EDIT on a base image (the first ref) must keep its canvas shape; a changed aspect means
    // the subject was redrawn. Flagged as an early reject, never silently passed (lib/edit-canvas).
    const base = req.refs?.[0]?.base64;
    mismatch =
      base && out.rawBytes ? canvasMismatch(Buffer.from(base, "base64"), out.rawBytes) : null;
    if (mismatch)
      console.error(`[jen-generate] early reject (canvas-mismatch): ${mismatch.reason}`);
  } catch (err) {
    // Only a failure the provider certainly did not bill costs $0 (trackBilling has the rule). Any
    // other keeps its estimate, or the figure the provider reported.
    const billed = billing.seen.status === "released" ? 0 : billedUsd(err.usage);
    settle({
      status: billed > 0 ? "charged" : billing.seen.status,
      ...(billed > 0 ? { usd: billed } : {}),
    });
    appendCost({
      provider,
      model: req.model,
      operation: "generate",
      size: req.size,
      quality: req.quality,
      n,
      hadRefs: !!req.refs?.length,
      estCostUsd,
      ...(billed != null ? { actualCostUsd: billed } : {}),
      payloadRef: req.outPath ?? "",
      costBasis,
      outcome: "fail",
      notes: String(err.message ?? err),
      prompt: req.prompt,
      assetKey: req.assetKey ?? req.label,
      attempt: req.attempt,
      failReason: classifyFailure(err.message ?? err),
    });
    artIter("fail", { failReason: classifyFailure(err.message ?? err) });
    appendRun({
      role: "art-director",
      model: req.model ?? provider,
      taskType: "image-generation",
      task: (req.label ?? prompt).slice(0, 40),
      outcome: "fail",
    });
    throw err;
  }

  const actualCostUsd = billedUsd(out?.usage);
  settle({ status: "charged", usd: actualCostUsd ?? undefined });
  const costRow = appendCost({
    provider,
    model: req.model,
    operation: "generate",
    size: req.size,
    quality: req.quality,
    n,
    hadRefs: !!req.refs?.length,
    estCostUsd,
    ...(actualCostUsd != null ? { actualCostUsd } : {}),
    payloadRef: imagePath,
    costBasis,
    outcome: mismatch ? "partial" : "pass",
    ...(mismatch ? { failReason: "canvas-mismatch", notes: mismatch.reason } : {}),
    prompt: req.prompt,
    assetKey: req.assetKey ?? req.label,
    attempt: req.attempt,
  });
  artIter(mismatch ? "partial" : "pass", mismatch ? { failReason: "canvas-mismatch" } : {});
  appendRun({
    role: "art-director",
    model: req.model ?? provider,
    taskType: "image-generation",
    task: (req.label ?? prompt).slice(0, 40),
    outcome: "pass",
  });
  const reg = recordArt(recordRoot(req.repoRoot), {
    ...generationRecord(liveReq, {
      provider,
      prompt,
      out,
      defaultModel: DEFAULT_OPENAI_IMAGE_MODEL,
    }),
    cost: {
      estUsd: estCostUsd,
      actualUsd: actualCostUsd,
      basis: costBasis,
      costEventId: costRow?.eventId,
    },
    artDirectionFingerprint: tasteFingerprint,
  });
  const earlyReject = mismatch && {
    reason: "canvas-mismatch",
    base: mismatch.base,
    output: mismatch.output,
    detail: mismatch.reason,
  };
  return {
    imagePath,
    requestId,
    estCostUsd,
    ...(actualCostUsd != null ? { actualCostUsd } : {}),
    success: true,
    needsBgRemoval,
    artId: reg?.artId ?? null,
    ...(reg?.error ? { provenanceError: reg.error } : {}),
    ...(earlyReject ? { earlyReject } : {}),
  };
}
