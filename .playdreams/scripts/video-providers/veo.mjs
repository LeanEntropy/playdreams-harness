// The Veo 3.1 Fast adapter — Google's video model through the Gemini API's OpenAI-compatible video
// surface (POST /videos, multipart/form-data -> {id,status}; GET /videos/{id} -> {status,url,error};
// download the url). Endpoint + model code per https://ai.google.dev/gemini-api/docs/openai.
// It implements the provider contract of spec §5.4 and NOTHING else: it never writes to the store,
// never reads sprite-set.json, never retries (every retry is money — backoff is the runner's job),
// never silently ignores a request field, and makes no LLM call. Provider-specific options arrive
// in req.ext.google and can never clobber a core field. Money-adjacent: submit refuses an invalid
// or unmatteable request before a single network call, so a spend can only follow a request the
// model can actually serve on a magenta ground. The pure surface (info, validateRequest,
// estimateCost, ProviderError) lives in veo-modes.mjs and is re-exported here — the contract is
// still one import.
//
// ctx (supplied by the job runner, Task 9): { fetch, apiKey, apiBase?, clock?, probe? }.
//   fetch   — Fetch-API transport; injected in tests so no live call is ever made.
//   apiKey  — GEMINI_API_KEY, resolved by the runner from the root config; the adapter never reads
//             process.env itself.
//   apiBase — override the endpoint base (default VEO_API_BASE); lets a scenario point at a stub.
//   clock   — () => ms, for submittedAt (default Date.now).
//   probe   — (path) => {durationSec,width,height}; fetchResult only. Default: ffprobe.
import { defaultProbe, streamToFile } from "./download.mjs";
import { hasMagentaSuffix } from "./prompt-suffix.mjs";
import { ProviderError, validateRequest } from "./veo-modes.mjs";
import { buildSubmitForm } from "./veo-request.mjs";

export { estimateCost, info, ProviderError, validateRequest } from "./veo-modes.mjs";

export const VEO_API_BASE = "https://generativelanguage.googleapis.com/v1beta/openai";

// The transport is INJECTED, never ambient: a missing ctx.fetch is a hard error, not a fall-through
// to globalThis.fetch. That fallback let a caller/test omission reach Gemini live with a real key;
// requiring the injected fetch means no submit can ever spend on an unintended transport.
function transport(ctx) {
  const fetchImpl = ctx?.fetch;
  if (typeof fetchImpl !== "function")
    throw new ProviderError("NO_TRANSPORT", "ctx.fetch is required (inject the transport)");
  return fetchImpl;
}

function requireKey(ctx) {
  const key = ctx?.apiKey;
  if (!key)
    throw new ProviderError("MISSING_CREDENTIAL", "GEMINI_API_KEY is not set", { field: "apiKey" });
  return key;
}

function authHeaders(apiKey) {
  return { Authorization: `Bearer ${apiKey}` };
}

async function readJson(res) {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { _rawText: text };
  }
}

async function providerErrorFrom(res, what) {
  const j = await readJson(res);
  const err = j.error ?? {};
  const status = err.status ?? err.code ?? res.status;
  const code =
    typeof status === "string" ? status : res.status === 429 ? "RESOURCE_EXHAUSTED" : "HTTP_ERROR";
  return new ProviderError(String(code), err.message ?? `${what} failed: HTTP ${res.status}`, {
    httpStatus: res.status,
    retryable: res.status === 429 || res.status >= 500,
  });
}

// The idempotency key defends against duplicate spend, so it is REQUIRED: an absent or empty
// clientRequestId would reach the paid POST as an undefined/empty Idempotency-Key and defeat the
// guard. Refused BEFORE any transport, so it can never cost money.
function requireClientRequestId(req) {
  const id = req?.clientRequestId;
  if (typeof id !== "string" || id === "")
    throw new ProviderError(
      "MISSING_CLIENT_REQUEST_ID",
      "clientRequestId (the idempotency key) is required and must be a non-empty string",
      { field: "clientRequestId" },
    );
  return id;
}

// Submit. Returns as soon as the provider ACCEPTS; never blocks on generation. Passes
// req.clientRequestId through as the provider idempotency key. Refuses an invalid, unmatteable,
// keyless or un-idempotent request BEFORE the network, so a bad request can never cost money. The
// body is multipart/form-data (the documented create shape); the conditioning images are attached
// there, so a paid conditioning request is never sent unconditioned.
export async function submit(req, ctx) {
  const check = validateRequest(req);
  if (!check.ok) throw new ProviderError(check.code, check.message, { field: check.field });
  if (!hasMagentaSuffix(req.prompt))
    throw new ProviderError(
      "MISSING_MAGENTA_SUFFIX",
      "prompt lacks the fixed magenta-background suffix; refusing to generate an unmatteable clip",
      { field: "prompt" },
    );
  const clientRequestId = requireClientRequestId(req);
  const apiKey = requireKey(ctx);
  const fetchImpl = transport(ctx);
  const base = ctx.apiBase ?? VEO_API_BASE;

  // Reads the conditioning images and strips ext of the reserved wire keys; may throw (a bad image)
  // but only BEFORE the network below.
  const body = buildSubmitForm(req);

  // No Content-Type: fetch sets multipart/form-data and its boundary from the FormData body.
  const res = await fetchImpl(`${base}/videos`, {
    method: "POST",
    headers: { ...authHeaders(apiKey), "Idempotency-Key": clientRequestId },
    body,
  });
  if (!res.ok) throw await providerErrorFrom(res, "submit");
  const j = await readJson(res);
  // A 2xx with no job id is an UNKNOWN BILLING outcome — the paid call may have been accepted but we
  // hold no handle to reconcile or poll it. Never return an undefined id as if it were a clean job.
  if (!j || typeof j.id !== "string" || j.id === "")
    throw new ProviderError(
      "UNKNOWN_BILLING",
      `submit returned HTTP ${res.status} with no job id; the request may have been charged and must be reconciled`,
      { httpStatus: res.status },
    );
  const clock = ctx.clock ?? Date.now;
  return {
    providerJobId: j.id,
    submittedAt: new Date(clock()).toISOString(),
    providerState: j.status ?? "processing",
  };
}

// Map the provider's status vocabulary to the contract's states. An unrecognized status is NOT
// silently treated as pending (see poll) — it maps to a distinct "unknown" outcome.
const STATE = {
  queued: "pending",
  pending: "pending",
  processing: "running",
  running: "running",
  completed: "succeeded",
  succeeded: "succeeded",
  failed: "failed",
  cancelled: "cancelled",
  canceled: "cancelled",
};

// A failure is billedOn success -> not charged; a success is charged but the surface reports no
// per-call figure (usd:null), so the runner keeps the reserved upper bound as the charge. Nothing
// in flight is charged yet.
function billingFor(state) {
  if (state === "succeeded") return { status: "charged", usd: null };
  if (state === "failed" || state === "cancelled") return { status: "not-charged", usd: null };
  return { status: "unknown", usd: null };
}

// Poll one job. Called by the runner, never the browser. Returns raw for the runner's use but never
// itself persists it — nothing here touches the filesystem.
export async function poll(providerJobId, ctx) {
  const apiKey = requireKey(ctx);
  const fetchImpl = transport(ctx);
  const base = ctx.apiBase ?? VEO_API_BASE;
  const res = await fetchImpl(`${base}/videos/${providerJobId}`, {
    method: "GET",
    headers: authHeaders(apiKey),
  });
  if (!res.ok) throw await providerErrorFrom(res, "poll");
  const raw = await readJson(res);
  // An unrecognized provider status is "unknown", never a silent "pending": a job in an unmapped
  // state must not be mistaken for one still legitimately in flight.
  const state = STATE[raw.status] ?? "unknown";
  const err = raw.error
    ? {
        code: String(raw.error.code ?? raw.error.status ?? "ERROR"),
        message: raw.error.message ?? String(raw.error),
      }
    : null;
  const progress = typeof raw.progress === "number" ? raw.progress : null;
  return { state, progress, error: err, billing: billingFor(state), raw };
}

// Stream the finished artifact to a caller-chosen path (in tmp/). NEVER returns a Buffer: bytes are
// hashed and counted in-flight through a Transform, and duration/dimensions come from a probe of
// the file on disk. Refuses if the job is not yet complete rather than inventing an artifact.
export async function fetchResult(providerJobId, destPath, ctx) {
  const status = await poll(providerJobId, ctx);
  // A terminal failure is NOT the same as "still running": report it distinctly so a caller never
  // waits on a job that will never produce an artifact.
  if (status.state === "failed" || status.state === "cancelled") {
    const why = status.error ? `: ${status.error.code} ${status.error.message}` : "";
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
  const url = status.raw?.url;
  if (!url)
    throw new ProviderError("NO_ARTIFACT", `job ${providerJobId} completed with no video url`);

  const apiKey = requireKey(ctx);
  const fetchImpl = transport(ctx);
  const res = await fetchImpl(url, { method: "GET", headers: authHeaders(apiKey) });
  if (!res.ok) throw await providerErrorFrom(res, "download");
  if (!res.body) throw new ProviderError("NO_ARTIFACT", "download response had no body");

  const { bytes, sha256 } = await streamToFile(res, destPath);

  const probe = ctx.probe ?? defaultProbe;
  const dims = probe(destPath, ctx) ?? {};
  return {
    bytes,
    sha256,
    mimeType: res.headers.get("content-type") ?? "video/mp4",
    durationSec: dims.durationSec ?? null,
    width: dims.width ?? null,
    height: dims.height ?? null,
  };
}

// Best-effort cancel. Veo cannot cancel an in-flight generation, so it reports that honestly
// without a network call rather than pretending to have stopped a paid job.
export async function cancel(_providerJobId, _ctx) {
  return { ok: false, reason: "Veo cannot cancel an in-flight generation" };
}
