// The Wan 2.2 image-to-video adapter — Alibaba's open video model served by the RunComfy Model API.
// It implements the same spec §5.4 contract as omni.mjs (info, estimateCost, validateRequest, submit,
// poll, fetchResult, cancel) and the same money posture: no store writes, no retries, no LLM call,
// and every refusal that can happen before the network does happen before it.
//
//   POST {base}/models/wan-ai/wan-2-2/image-to-video  JSON {prompt, img_url, resolution, duration,
//        prompt_extend, negative_prompt?, seed?}                          -> {request_id}
//   GET  {base}/requests/{id}/status   -> {status: in_queue | in_progress | completed | cancelled}
//   GET  {base}/requests/{id}/result   -> {status, output: {video | videos[]}}
//   POST {base}/requests/{id}/cancel   (queued requests only)
// Same request lifecycle as the harness's RunComfy image backend (jen-generate.mjs runRunComfy), and
// the exact call a field project made for its Wan clips (2026-10-17).
//
// ctx: { fetch, apiKey, apiKeys?, tokenSlot?, apiBase?, clock?, probe? } — as Omni's, plus the
// RunComfy token chain (apiKeys, lib/runcomfy-tokens.mjs) and the slot that submitted a polled job
// (tokenSlot, from the job record). Resolved by the caller; the adapter never reads process.env.
// A key goes ONLY into the Authorization header to the API origin: never into a download from
// another host, an error message or a returned value.
import { readFileSync } from "node:fs";
import { submitWithFailover } from "../lib/runcomfy-tokens.mjs";
import { paidSubmit, settleJob } from "../video-spend.mjs";
import { probeClip, streamToFile } from "./download.mjs";
import { hasMagentaSuffix } from "./prompt-suffix.mjs";
import {
  auth,
  base,
  early,
  getJson,
  httpError,
  readJson,
  rememberSlot,
  requireChain,
  scrub,
  tokenFor,
  transport,
} from "./wan-http.mjs";
import { estimateCost, info, ProviderError, validateRequest, WAN_MODEL_ID } from "./wan-modes.mjs";

export { RUNCOMFY_API_BASE } from "./wan-http.mjs";
export { estimateCost, info, ProviderError, validateRequest } from "./wan-modes.mjs";

const WIRE_RESOLUTION = { "480p": "480P", "1080p": "1080P" };
// Wire keys the core request owns; stripped from req.ext.runcomfy so an option can never re-price,
// re-prompt or re-condition a paid call. prompt_extend stays off: RunComfy's "magic prompt" rewrite
// could paraphrase the magenta-ground instruction away.
const RESERVED = [
  "prompt",
  "img_url",
  "resolution",
  "duration",
  "negative_prompt",
  "seed",
  "prompt_extend",
];

function startImageUri(path) {
  try {
    return `data:image/png;base64,${readFileSync(path).toString("base64")}`;
  } catch (e) {
    throw early(
      "CONDITIONING_UNREADABLE",
      `cannot read the start conditioning image (${path}): ${e.code ?? e.message}`,
      "conditioningImages",
    );
  }
}

/** The JSON submit body. Exported for tests; called only after every pre-network check. */
export function buildSubmitBody(req) {
  const ext = { ...(req.ext?.runcomfy ?? {}) };
  for (const k of RESERVED) delete ext[k];
  const body = {
    ...ext,
    prompt: String(req.prompt).trimEnd(),
    img_url: startImageUri(req.conditioningImages.start),
    resolution: WIRE_RESOLUTION[req.resolution],
    duration: req.durationSec,
    prompt_extend: false,
  };
  if (typeof req.negativePrompt === "string" && req.negativePrompt.trim() !== "")
    body.negative_prompt = req.negativePrompt;
  if (Number.isInteger(req.seed)) body.seed = req.seed;
  return body;
}

// Submit. Returns once RunComfy accepts; never waits on generation. RunComfy documents no
// idempotency key, so none is sent — clientRequestId is still REQUIRED, because the take lifecycle's
// own duplicate-spend guard is keyed on it.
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
  const chain = requireChain(ctx);
  transport(ctx);
  const body = JSON.stringify(buildSubmitBody(req));
  // The spending cap (video-spend.mjs): the last check, so nothing is reserved for a bad request.
  const usd = estimateCost(req).upperBoundUsd;
  return paidSubmit(info.providerId, req, usd, ctx, (f) => post(f, chain, body, ctx));
}

async function post(fetchImpl, chain, body, ctx) {
  // Walks the token chain only on a pre-acceptance rejection (401/402/403/429); a 5xx, another 4xx
  // or a network error ends it, and once a request_id exists nothing is ever submitted again.
  const { res, slot } = await submitWithFailover(chain, (key) =>
    fetchImpl(`${base(ctx)}/models/${WAN_MODEL_ID}`, {
      method: "POST",
      headers: { ...auth(key), "Content-Type": "application/json" },
      body,
    }),
  );
  if (!res.ok) throw await httpError(res, "submit", ctx);
  const j = await readJson(res);
  const id = j?.request_id;
  if (typeof id !== "string" || id === "")
    throw new ProviderError(
      "UNKNOWN_BILLING",
      `submit returned HTTP ${res.status} with no request_id; the request may have been charged and must be reconciled`,
      { httpStatus: res.status },
    );
  rememberSlot(id, slot);
  const clock = ctx.clock ?? Date.now;
  return {
    providerJobId: id,
    submittedAt: new Date(clock()).toISOString(),
    providerState: j.status ?? "in_queue",
    tokenSlot: slot, // the slot NAME the job record keeps, so its polls use the same token
  };
}

const STATE = {
  in_queue: "pending",
  queued: "pending",
  pending: "pending",
  in_progress: "running",
  running: "running",
  processing: "running",
  cancelled: "cancelled",
  canceled: "cancelled",
  failed: "failed",
  error: "failed",
};

export function videoUrlOf(result) {
  const o = result?.output ?? {};
  const url = o.video ?? (Array.isArray(o.videos) ? o.videos[0] : null);
  return typeof url === "string" && url !== "" ? url : null;
}

// Success is charged at the mode-table price (usd null -> the runner books the reserved bound). A
// queued request RunComfy cancelled never ran: not charged. A FAILED request is booked CHARGED at the
// same bound (owner decision, 2026-10-18): RunComfy does not document failure billing, and a booked
// worst case is honest where an open `unknown` would never settle.
function billingFor(state) {
  if (state === "succeeded" || state === "failed") return { status: "charged", usd: null };
  if (state === "cancelled") return { status: "not-charged", usd: null };
  return { status: "unknown", usd: null };
}

const outcome = (state, raw, error = null) => ({
  state,
  progress: null,
  error,
  billing: billingFor(state),
  raw,
});

// Poll one request. A `completed` status is only success once the RESULT carries a video: RunComfy
// can report the request completed while the result lags or carries its own failure (the quirk
// jen-generate.mjs classifyRunComfyResult handles for images).
export async function poll(providerJobId, ctx) {
  const status = await pollOnce(providerJobId, ctx);
  settleJob(info.providerId, providerJobId, status.billing);
  return status;
}

async function pollOnce(providerJobId, ctx) {
  const { key } = tokenFor(ctx, providerJobId);
  const s = await getJson(ctx, `/requests/${providerJobId}/status`, "status", key);
  const status = String(s?.status ?? "");
  if (status !== "completed" && status !== "succeeded") {
    const state = STATE[status] ?? "unknown";
    const err =
      state === "failed"
        ? {
            code: "FAILED",
            message: scrub(s?.error?.message ?? s?.error ?? "RunComfy request failed", ctx),
          }
        : null;
    return outcome(state, { status }, err);
  }
  const r = await getJson(ctx, `/requests/${providerJobId}/result`, "result", key);
  if (r?.status === "failed" || r?.error) {
    const message = scrub(r?.error?.message ?? r?.error ?? "RunComfy result failed", ctx);
    return outcome(
      "failed",
      { status: "failed" },
      { code: String(r?.error?.code ?? "FAILED"), message },
    );
  }
  const url = videoUrlOf(r);
  if (!url) return outcome("running", { status: "completed-awaiting-result" });
  return outcome("succeeded", { status, url });
}

// The download URL is RunComfy's public storage host, not the API: the bearer token is sent only when
// the URL is on the API origin itself, so the key never travels to a third host.
function isApiOrigin(url, ctx) {
  try {
    return new URL(url).origin === new URL(base(ctx)).origin;
  } catch {
    return false;
  }
}

// Stream the finished clip to destPath (in tmp/). Never a Buffer; refuses a job that is not done.
export async function fetchResult(providerJobId, destPath, ctx) {
  const status = await poll(providerJobId, ctx);
  if (status.state === "failed" || status.state === "cancelled") {
    const why = status.error ? `: ${status.error.message}` : "";
    throw new ProviderError(
      "JOB_FAILED",
      `job ${providerJobId} terminated ${status.state}${why}; nothing to fetch`,
      { retryable: false },
    );
  }
  if (status.state === "unknown")
    throw new ProviderError(
      "UNKNOWN_STATUS",
      `job ${providerJobId} is in an unrecognized provider state; refusing to fetch`,
    );
  if (status.state !== "succeeded")
    throw new ProviderError(
      "NOT_READY",
      `job ${providerJobId} is ${status.state}, not ready to fetch`,
    );
  const url = status.raw.url;
  const onApi = isApiOrigin(url, ctx);
  if (!onApi && !/^https:\/\//i.test(url))
    throw new ProviderError("NO_ARTIFACT", `job ${providerJobId} returned a non-https video url`);
  const headers = onApi ? auth(tokenFor(ctx, providerJobId).key) : {};
  const res = await transport(ctx)(url, { method: "GET", headers });
  if (!res.ok) throw await httpError(res, "download", ctx);
  if (!res.body) throw new ProviderError("NO_ARTIFACT", "download response had no body");
  const { bytes, sha256 } = await streamToFile(res, destPath);
  const mimeType = res.headers.get("content-type") ?? "video/mp4";
  return probeClip(destPath, ctx, { bytes, sha256, mimeType });
}

const NOT_QUEUED = "RunComfy can only cancel a video that is still waiting in its queue.";
// Best-effort. RunComfy cancels QUEUED requests only, so the cancel is confirmed (ok:true, which
// releases the reservation) only when a follow-up status read says `cancelled`.
export async function cancel(providerJobId, ctx) {
  try {
    const { key } = tokenFor(ctx, providerJobId);
    const res = await transport(ctx)(`${base(ctx)}/requests/${providerJobId}/cancel`, {
      method: "POST",
      headers: auth(key),
    });
    if (!res.ok)
      return {
        ok: false,
        reason: `RunComfy refused the cancel (HTTP ${res.status}); only queued requests can be cancelled`,
      };
    const s = await getJson(ctx, `/requests/${providerJobId}/status`, "status", key);
    if (STATE[s?.status] === "cancelled") {
      settleJob(info.providerId, providerJobId, billingFor("cancelled"));
      return { ok: true };
    }
    const { outcome } = await res.json().catch(() => ({}));
    if (outcome === "not_cancellable") return { ok: false, reason: NOT_QUEUED };
    return {
      ok: false,
      reason: `RunComfy accepted the cancel but the request is still ${s?.status ?? "unknown"}`,
    };
  } catch (e) {
    return { ok: false, reason: scrub(e.message, ctx) };
  }
}
