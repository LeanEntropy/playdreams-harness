// RunComfy's read side, split out of jen-generate.mjs (at its line ceiling): classify a result,
// poll a request to its end, and COLLECT an already-accepted request by its id. Every function
// here only READS (GET status / result / image); none of them can submit, so nothing reachable
// from this module can pay for a generation twice. jen-generate.mjs re-exports the first two.
import { RUNCOMFY_API_BASE } from "./video-providers/wan-http.mjs";

// RunComfy reports the REQUEST status:'completed' while the RESULT body may carry its own
// status:'failed'+error (e.g. 3043) or simply lack output.image. Classify so the caller reports
// the real failure instead of an opaque "no output.image" (an accepted job is never resubmitted).
export function classifyRunComfyResult(result) {
  const r = result ?? {};
  if (r.status === "failed" || r.error) {
    const code = r.error?.code ?? r.code ?? null;
    return {
      ok: false,
      state: "failed",
      errorCode: code,
      reason: r.error?.message ?? `RunComfy job failed${code != null ? ` (${code})` : ""}`,
      retryable: true,
    };
  }
  // Edit models may answer with output.images[] instead of output.image.
  const image = r.output?.image ?? r.output?.images?.[0];
  if (!image)
    return {
      ok: false,
      state: "empty",
      errorCode: null,
      reason: "RunComfy result has no output.image",
      retryable: true,
    };
  return { ok: true, state: "ok", image, errorCode: null, reason: "" };
}

export async function pollRunComfy(
  requestId,
  { fetchStatus, fetchResult, sleep, timeoutMs = 240000, clock = () => Date.now() },
) {
  const start = clock();
  while (clock() - start < timeoutMs) {
    const { status } = await fetchStatus(requestId);
    if (status === "completed") {
      // The result body can lag the 'completed' status (output.image not yet populated);
      // return only once it carries an image or an explicit failure, else keep polling.
      const result = await fetchResult(requestId);
      if (
        result?.output?.image ||
        result?.output?.images?.length ||
        result?.status === "failed" ||
        result?.error
      )
        return result;
    }
    if (status === "cancelled") throw new Error(`RunComfy request ${requestId} cancelled`);
    await sleep(3000);
  }
  throw new Error(`RunComfy request ${requestId} timed out after ${timeoutMs}ms`);
}

async function jsonOk(res, what) {
  if (!res.ok) throw new Error(`${what} failed: HTTP ${res.status}`);
  return res.json();
}

/**
 * Collect an accepted request by its id: the restart path for a job whose provider id is on disk.
 * GET only — status, result, the image — never a submit. Returns
 *   { state: "completed", bytes, image }  the image was ready and downloaded
 *   { state: "pending" }                  still running (or the result body lags): try again later
 *   { state: "failed", reason }           the provider reports a terminal failure or cancellation
 * Anything else (network, auth, HTTP error) THROWS: the caller keeps the record as it is.
 * o = { apiBase, key, fetch }
 */
export async function collectRunComfy(requestId, o) {
  const { apiBase = RUNCOMFY_API_BASE, key = "", fetch: _fetch = fetch } = o;
  const headers = { Authorization: `Bearer ${key}` };
  const get = async (leaf, what) =>
    jsonOk(await _fetch(`${apiBase}/requests/${requestId}/${leaf}`, { headers }), what);
  const { status } = await get("status", "RunComfy status");
  if (status === "cancelled") return { state: "failed", reason: "cancelled at the provider" };
  if (status !== "completed") return { state: "pending" };
  const verdict = classifyRunComfyResult(await get("result", "RunComfy result"));
  if (verdict.state === "empty") return { state: "pending" };
  if (!verdict.ok) return { state: "failed", reason: verdict.reason };
  const img = await _fetch(verdict.image);
  if (!img.ok) throw new Error(`RunComfy image download failed: HTTP ${img.status}`);
  return { state: "completed", bytes: Buffer.from(await img.arrayBuffer()), image: verdict.image };
}

// The receipt as a child process reports it: one stderr line its parent (the studio's spawn seam)
// parses while the call is still running. The id and the token SLOT name only, never a key.
export const ACCEPTED_TAG = "[pd-accepted] ";
export const ACCEPT_RECEIPT_ENV = "PD_ACCEPT_RECEIPT";
export const emitAcceptedLine = ({ backend, requestId, tokenSlot }, write = console.error) =>
  write(`${ACCEPTED_TAG}${JSON.stringify({ backend, requestId, tokenSlot: tokenSlot ?? null })}`);

/** One stderr line -> the receipt it carries, or null. */
export function parseAcceptedLine(line) {
  const i = String(line).indexOf(ACCEPTED_TAG);
  if (i < 0) return null;
  try {
    const r = JSON.parse(
      String(line)
        .slice(i + ACCEPTED_TAG.length)
        .trim(),
    );
    return typeof r?.requestId === "string" && r.requestId ? r : null;
  } catch {
    return null;
  }
}
