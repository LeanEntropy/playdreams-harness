// The Gemini Omni 1.2 Flash adapter — Google's video model through the Interactions API
// (https://aistudio.google.com/docs/omni, https://aistudio.google.com/docs/background-execution).
//
//   POST {base}/interactions       JSON, background: true  -> { id, status: "in_progress" }
//   GET  {base}/interactions/{id}                          -> { status, steps, usage, errors }
//
// It implements the provider contract of spec §5.4 and NOTHING else: it never writes to the store,
// never retries (every retry is money), never silently ignores a request field, and makes no LLM
// call. The job always runs in the background, because only then does Google give the job number at
// once, and with that number any later session can collect the clip. If Google refuses a background
// job, the submit fails; it never falls back to a request that a closed session would lose.
//
// ctx (supplied by the job runner): { fetch, apiKey, apiBase?, clock?, probe? }.
//   fetch   — Fetch-API transport, INJECTED, never ambient: a missing one is a hard error, so no
//             omission can reach Google live with a real key.
//   apiKey  — GEMINI_API_KEY, resolved by the caller. It goes only into the x-goog-api-key header to
//             the API's own origin: never into an address, a message, a returned value or a
//             download from another host.
//   apiBase — override the endpoint base; lets a test point at a stub.
//   request — the job's own request; poll only. Its length is what the reported tokens are held to.
//   probe   — (path) => { durationSec, width, height }; fetchResult only. Default: ffprobe.
import { closeSync, openSync, readSync, rmSync } from "node:fs";
import { GEMINI_API_BASE } from "../jen-config.mjs";
import { paidSubmit, settleJob } from "../video-spend.mjs";
import { probeClip, streamToFile } from "./download.mjs";
import { errorFrom, isMp4, jobNumber, readJob, readJson, scrub } from "./omni-answer.mjs";
import { estimateCost, info, measuredCost, ProviderError, validateRequest } from "./omni-modes.mjs";
import { buildSubmitBody } from "./omni-request.mjs";
import { hasMagentaSuffix } from "./prompt-suffix.mjs";

export { estimateCost, info, ProviderError, validateRequest } from "./omni-modes.mjs";

const early = (code, message, field) =>
  new ProviderError(code, message, { field, preNetwork: true });
const base = (ctx) => String(ctx.apiBase ?? GEMINI_API_BASE).replace(/\/+$/, "");

function transport(ctx) {
  if (typeof ctx?.fetch !== "function")
    throw early("NO_TRANSPORT", "ctx.fetch is required (inject the transport)");
  return ctx.fetch;
}

// A key with a stray character is refused here: fetch would put the whole of it into its own error.
function headers(ctx) {
  const key = ctx?.apiKey;
  if (!key) throw early("MISSING_CREDENTIAL", "GEMINI_API_KEY is not set", "apiKey");
  if (typeof key !== "string" || !/^[\x21-\x7e]+$/.test(key))
    throw early("MISSING_CREDENTIAL", "GEMINI_API_KEY holds a space or an odd character", "apiKey");
  return { "x-goog-api-key": key };
}

// Submit. Returns as soon as Google ACCEPTS; never waits for the clip. Every check that needs no
// network comes first, so a bad request can never cost money. Google documents no idempotency key,
// so nothing protects a second POST: clientRequestId is still REQUIRED, because the take
// lifecycle's own duplicate-spend guard is keyed on it.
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
  transport(ctx);
  const init = {
    method: "POST",
    headers: { ...headers(ctx), "Content-Type": "application/json" },
    body: buildSubmitBody(req),
    redirect: "error", // the key and a paid request go to Google's own address only
  };
  // The spending cap (video-spend.mjs): the last check, so nothing is reserved for a bad request.
  const usd = estimateCost(req).upperBoundUsd;
  return paidSubmit(info.providerId, req, usd, ctx, (send) => post(send, init, ctx));
}

async function post(send, init, ctx) {
  const res = await send(`${base(ctx)}/interactions`, init);
  if (!res.ok) throw await errorFrom(res, "submit", ctx);
  let j = null;
  try {
    j = await readJson(res);
  } catch {} // the connection broke after Google accepted: the outcome is unknown, as below
  const id = jobNumber(j?.id);
  // Accepted without a job number: the paid job may be running and nothing here can ask for it.
  if (!id)
    throw new ProviderError(
      "UNKNOWN_BILLING",
      `submit returned HTTP ${res.status} with no job id; the request may have been charged and must be reconciled`,
      { httpStatus: res.status },
    );
  return {
    providerJobId: id,
    submittedAt: new Date((ctx.clock ?? Date.now)()).toISOString(),
    providerState: scrub(j.status ?? "in_progress", ctx),
  };
}

async function getJob(providerJobId, ctx) {
  const id = jobNumber(providerJobId);
  if (!id) throw new ProviderError("BAD_JOB_ID", "this job number is not one of Google's");
  const res = await transport(ctx)(`${base(ctx)}/interactions/${encodeURIComponent(id)}`, {
    method: "GET",
    headers: headers(ctx),
    redirect: "error",
  });
  if (!res.ok) throw await errorFrom(res, "poll", ctx);
  return readJob(await readJson(res), ctx);
}

// A finished clip costs what its tokens cost; without figures that add up, usd is null and the
// runner books the reserved amount. A job that was accepted and then failed is booked in full too:
// Google does not say that it is free. Nothing in flight is charged yet.
function billingFor({ state, usage }, ctx) {
  if (state === "succeeded")
    return { status: "charged", ...measuredCost(usage, ctx.request?.durationSec) };
  if (state === "failed" || state === "cancelled") return { status: "charged", usd: null };
  return { status: "unknown", usd: null };
}

// Poll one job. Called by the runner, never the browser. `raw` carries the reported usage and never
// the clip, which arrives inside a finished answer.
export async function poll(providerJobId, ctx) {
  const job = await getJob(providerJobId, ctx);
  const billing = billingFor(job, ctx);
  settleJob(info.providerId, providerJobId, billing);
  return { state: job.state, progress: null, error: job.error, billing, raw: { usage: job.usage } };
}

const FETCH_REFUSALS = {
  failed: "JOB_FAILED",
  cancelled: "JOB_FAILED",
  unknown: "UNKNOWN_STATUS",
};

// Write the finished clip to a caller-chosen path, hashed on the way, and read its duration and size
// from the file on disk. Refuses a job that is not finished rather than inventing an artifact.
export async function fetchResult(providerJobId, destPath, ctx) {
  const job = await getJob(providerJobId, ctx);
  if (job.state !== "succeeded") {
    const why = job.error ? `: ${job.error.code} ${job.error.message}` : "";
    throw new ProviderError(
      FETCH_REFUSALS[job.state] ?? "NOT_READY",
      `job ${providerJobId} is ${job.state}${why}; there is no clip to fetch`,
    );
  }
  const res = job.video.data
    ? new Response(Buffer.from(job.video.data, "base64"))
    : await download(job.video.uri, ctx);
  if (!res.body) throw new ProviderError("NO_ARTIFACT", "the clip's download had no body");
  const { bytes, sha256 } = await streamToFile(res, destPath);
  if (!isMp4(headOf(destPath))) {
    rmSync(destPath, { force: true });
    const e = new ProviderError("NO_ARTIFACT", "what Google sent as the clip is not an MP4 file");
    throw Object.assign(e, { gone: e.message });
  }
  return probeClip(destPath, ctx, { bytes, sha256, mimeType: "video/mp4" });
}

function headOf(path) {
  const fd = openSync(path, "r");
  try {
    const head = Buffer.alloc(16);
    return head.subarray(0, readSync(fd, head, 0, 16, 0));
  } finally {
    closeSync(fd);
  }
}

// A clip given as an address (Google's Files API). The key goes along only to the API's own origin,
// and a redirect away from it is refused.
async function download(uri, ctx) {
  let url = null;
  try {
    url = new URL(uri);
  } catch {}
  if (url?.origin !== new URL(base(ctx)).origin)
    throw new ProviderError("NO_ARTIFACT", "the clip's address is not on Google's API host");
  if (!url.pathname.endsWith(":download")) url.pathname += ":download";
  url.searchParams.set("alt", "media");
  const res = await transport(ctx)(url.href, {
    method: "GET",
    headers: headers(ctx),
    redirect: "error",
  });
  if (!res.ok) throw await errorFrom(res, "download", ctx);
  return res;
}

// Omni jobs can be stopped, but Google does not say that a stopped one is free. Stopping would lose
// the clip and give no money back, so the job is left to finish and is collected.
export async function cancel(_providerJobId, _ctx) {
  return {
    ok: false,
    reason:
      "a Google video is not stopped, since it may be charged anyway; it is collected when done",
  };
}
