// The Wan 2.2 image-to-video adapter on Alibaba Cloud Model Studio (DashScope). Same spec §5.4
// contract as wan.mjs (RunComfy) and omni.mjs: info, estimateCost, validateRequest, submit, poll,
// fetchResult, cancel. No store writes, no retries (every retry is money), no LLM call, and every
// refusal that can happen before the network happens before it.
//
//   POST {base}/api/v1/services/aigc/video-generation/video-synthesis   X-DashScope-Async: enable
//        {model, input: {prompt, img_url, negative_prompt?}, parameters: {resolution, duration,
//        prompt_extend, seed?, watermark}}                               -> {output: {task_id}}
//   GET  {base}/api/v1/tasks/{task_id}  -> {output: {task_status, video_url?, code?, message?}}
// task_status: PENDING | RUNNING | SUCCEEDED | FAILED | CANCELED | UNKNOWN; video_url lives 24 h.
// Source: https://www.alibabacloud.com/help/en/model-studio/legacy-image-to-video-api-reference/
//
// ctx: { fetch, apiKey, apiBase?, clock?, probe? }. apiKey is DASHSCOPE_API_KEY, resolved by the
// caller; the adapter never reads process.env. The key goes only to the API origin.
import { readFileSync } from "node:fs";
import { decodePng } from "../png-codec.mjs";
import { paidSubmit, settleJob } from "../video-spend.mjs";
import { probeClip, streamToFile } from "./download.mjs";
import { encodeRgb, flattenOnKey } from "./frame-image.mjs";
import { hasMagentaSuffix } from "./prompt-suffix.mjs";
import { goneFrom } from "./provider-error.mjs";
import {
  DASHSCOPE_WAN_MODEL_ID,
  estimateCost,
  info,
  ProviderError,
  validateRequest,
} from "./wan-dashscope-modes.mjs";

export {
  DASHSCOPE_WAN_MODEL_ID,
  estimateCost,
  info,
  ProviderError,
  validateRequest,
} from "./wan-dashscope-modes.mjs";

// The legacy international host still works (the API reference's migration note); a workspace host
// (https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com) goes in DASHSCOPE_API_BASE.
export const DASHSCOPE_API_BASE = "https://dashscope-intl.aliyuncs.com";
const SUBMIT_PATH = "/api/v1/services/aigc/video-generation/video-synthesis";
const WIRE_RESOLUTION = { "480p": "480P", "1080p": "1080P" };

const early = (code, message, field) =>
  new ProviderError(code, message, { field, preNetwork: true });
const base = (ctx) => String(ctx.apiBase ?? DASHSCOPE_API_BASE).replace(/\/+$/, "");
const auth = (ctx) => ({ Authorization: `Bearer ${ctx.apiKey}` });
const scrub = (text, ctx) => {
  const s = String(text ?? "");
  return ctx?.apiKey ? s.split(ctx.apiKey).join("[redacted]") : s;
};

function transport(ctx) {
  if (typeof ctx?.fetch !== "function")
    throw early("NO_TRANSPORT", "ctx.fetch is required (inject the transport)");
  return ctx.fetch;
}

function requireKey(ctx) {
  if (!ctx?.apiKey)
    throw early(
      "MISSING_CREDENTIAL",
      "DASHSCOPE_API_KEY is not set — add it to the project .env (or the publisher env file) to use Wan 2.2 on Alibaba Cloud",
      "apiKey",
    );
}

async function readJson(res) {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { _rawText: text.slice(0, 300) };
  }
}

async function httpError(res, what, ctx) {
  const j = await readJson(res);
  const detail = j?.message ?? j?.code ?? j?._rawText ?? "";
  const code =
    res.status === 401 || res.status === 403
      ? "AUTH"
      : res.status === 429
        ? "RESOURCE_EXHAUSTED"
        : "HTTP_ERROR";
  const hint =
    code === "AUTH"
      ? " (check DASHSCOPE_API_KEY and that its region matches DASHSCOPE_API_BASE)"
      : "";
  const e = new ProviderError(
    code,
    scrub(
      `DashScope ${what} failed: HTTP ${res.status}${hint} ${String(detail).slice(0, 300)}`.trim(),
      ctx,
    ),
    { httpStatus: res.status, retryable: res.status === 429 || res.status >= 500 },
  );
  return Object.assign(e, { gone: goneFrom(res.status, what, j?._rawText === undefined) });
}

// DashScope refuses a PNG with an alpha channel, so the start frame is flattened onto the magenta
// ground the prompt names (the same key the matte removes) and sent as an RGB data URI.
export function startImageUri(path) {
  let png;
  try {
    png = decodePng(readFileSync(path));
  } catch (e) {
    throw early(
      "CONDITIONING_UNREADABLE",
      `cannot read the start conditioning image as PNG (${path}): ${e.code ?? e.message}`,
      "conditioningImages",
    );
  }
  flattenOnKey(png);
  return `data:image/png;base64,${encodeRgb(png).toString("base64")}`;
}

/** The JSON submit body. Exported for tests; called only after every pre-network check. */
export function buildSubmitBody(req) {
  const input = {
    prompt: String(req.prompt).trimEnd(),
    img_url: startImageUri(req.conditioningImages.start),
  };
  if (typeof req.negativePrompt === "string" && req.negativePrompt.trim() !== "")
    input.negative_prompt = req.negativePrompt;
  // prompt_extend off: the "smart rewriting" could paraphrase the magenta-ground instruction away.
  const parameters = {
    resolution: WIRE_RESOLUTION[req.resolution],
    duration: req.durationSec,
    prompt_extend: false,
    watermark: false,
  };
  if (Number.isInteger(req.seed)) parameters.seed = req.seed;
  return { model: DASHSCOPE_WAN_MODEL_ID, input, parameters };
}

export async function submit(req, ctx) {
  const check = validateRequest(req);
  if (!check.ok) throw early(check.code, check.message, check.field);
  if (!hasMagentaSuffix(req.prompt))
    throw early(
      "MISSING_MAGENTA_SUFFIX",
      "prompt lacks the fixed magenta-background suffix; refusing to generate an unmatteable clip",
      "prompt",
    );
  if (typeof req.clientRequestId !== "string" || req.clientRequestId === "")
    throw early("MISSING_CLIENT_REQUEST_ID", "clientRequestId is required", "clientRequestId");
  requireKey(ctx);
  transport(ctx);
  const body = buildSubmitBody(req);
  // The spending cap (video-spend.mjs): the last check, so nothing is reserved for a bad request.
  const usd = estimateCost(req).upperBoundUsd;
  return paidSubmit(info.providerId, req, usd, ctx, (fetchImpl) => post(fetchImpl, body, ctx));
}

async function post(fetchImpl, body, ctx) {
  const res = await fetchImpl(`${base(ctx)}${SUBMIT_PATH}`, {
    method: "POST",
    headers: { ...auth(ctx), "Content-Type": "application/json", "X-DashScope-Async": "enable" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await httpError(res, "submit", ctx);
  const j = await readJson(res);
  const id = j?.output?.task_id;
  if (typeof id !== "string" || id === "")
    throw new ProviderError(
      "UNKNOWN_BILLING",
      `submit returned HTTP ${res.status} with no task_id; the request may have been charged and must be reconciled`,
      { httpStatus: res.status },
    );
  const clock = ctx.clock ?? Date.now;
  return {
    providerJobId: id,
    submittedAt: new Date(clock()).toISOString(),
    providerState: j.output.task_status ?? "PENDING",
  };
}

const STATE = {
  PENDING: "pending",
  RUNNING: "running",
  SUCCEEDED: "succeeded",
  FAILED: "failed",
  CANCELED: "cancelled",
};

// Only the documented model gets its money back: wan-dashscope-modes.mjs quotes Alibaba's price page
// for wan2.2-i2v-plus. A model added there needs its own such line. A success bills the table price.
function billingFor(state) {
  if (state === "succeeded") return { status: "charged", usd: null };
  if (state === "failed" || state === "cancelled") return { status: "not-charged", usd: null };
  return { status: "unknown", usd: null };
}

export async function poll(providerJobId, ctx) {
  requireKey(ctx);
  const res = await transport(ctx)(
    `${base(ctx)}/api/v1/tasks/${encodeURIComponent(providerJobId)}`,
    {
      method: "GET",
      headers: auth(ctx),
    },
  );
  if (!res.ok) throw await httpError(res, "status", ctx);
  const o = (await readJson(res))?.output ?? {};
  const status = String(o.task_status ?? "");
  let state = STATE[status] ?? "unknown";
  const url = typeof o.video_url === "string" && o.video_url !== "" ? o.video_url : null;
  if (state === "succeeded" && !url) state = "running";
  const error =
    state === "failed"
      ? {
          code: String(o.code ?? "FAILED"),
          message: scrub(o.message ?? "DashScope task failed", ctx),
        }
      : null;
  const billing = billingFor(state);
  settleJob(info.providerId, providerJobId, billing);
  const gone = status === "UNKNOWN"; // DashScope's word for a task it does not know (any more)
  return { state, progress: null, error, billing, gone, raw: { status, url } };
}

// The video URL is Alibaba's object storage, not the API: the key is never sent with the download.
export async function fetchResult(providerJobId, destPath, ctx) {
  const status = await poll(providerJobId, ctx);
  if (status.state === "failed" || status.state === "cancelled") {
    const why = status.error ? `: ${status.error.message}` : "";
    throw new ProviderError(
      "JOB_FAILED",
      `job ${providerJobId} terminated ${status.state}${why}; nothing to fetch`,
      {
        retryable: false,
      },
    );
  }
  if (status.state !== "succeeded")
    throw new ProviderError(
      status.state === "unknown" ? "UNKNOWN_STATUS" : "NOT_READY",
      `job ${providerJobId} is ${status.state}, not ready to fetch`,
    );
  const url = status.raw.url;
  if (!/^https:\/\//i.test(url))
    throw new ProviderError("NO_ARTIFACT", `job ${providerJobId} returned a non-https video url`);
  const res = await transport(ctx)(url, { method: "GET", headers: {} });
  if (!res.ok) throw await httpError(res, "download", ctx);
  if (!res.body) throw new ProviderError("NO_ARTIFACT", "download response had no body");
  const { bytes, sha256 } = await streamToFile(res, destPath);
  const mimeType = res.headers.get("content-type") ?? "video/mp4";
  return probeClip(destPath, ctx, { bytes, sha256, mimeType });
}

// The API reference documents no cancel endpoint, so a cancel is never confirmed.
export async function cancel() {
  return {
    ok: false,
    reason:
      "Alibaba Cloud documents no cancel for Wan 2.2 tasks; the task runs to completion (a failed task is not billed)",
  };
}
