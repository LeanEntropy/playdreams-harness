// What Google answers, checked before anything else sees it: a bounded body, an object, a known
// status, a job number that is safe in an address, and a video that really is an MP4. Internal to
// omni.mjs. An answer that does not fit is an error, never a guess. The key never leaves in a
// message, whatever a body echoes.
import { ProviderError } from "./omni-modes.mjs";
import { goneFrom } from "./provider-error.mjs";

export const MAX_ANSWER_BYTES = 128 * 1024 * 1024; // a finished job carries its clip as base64
const MAX_ID = 1024;

/** `text` without the key, control characters and most of its length. */
export function scrub(text, ctx) {
  let s = String(text ?? "");
  if (ctx?.apiKey) s = s.split(ctx.apiKey).join("[redacted]");
  // biome-ignore lint/suspicious/noControlCharactersInRegex: they are what is removed
  return s.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 300);
}

/** The body as text, refused past the limit instead of filling the memory. */
export async function readBounded(res, max = MAX_ANSWER_BYTES) {
  if (!res.body) return "";
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > max) throw new ProviderError("BAD_ANSWER", "Google's answer is too large to read");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export async function readJson(res) {
  try {
    const j = JSON.parse(await readBounded(res));
    return isObject(j) ? j : null;
  } catch (e) {
    if (e instanceof SyntaxError) return null;
    throw e;
  }
}

// Google's statuses for "refused before any work": its billing page says they are not billed.
const REFUSED = new Set([400, 401, 402, 403, 404, 422, 429]);

/**
 * The error of a non-2xx answer. `refused` marks a clear refusal: one of those statuses AND Google's
 * own error object, since a proxy on the way can answer 4xx after passing a request on.
 */
export async function errorFrom(res, what, ctx) {
  let err = null;
  try {
    const body = JSON.parse(await readBounded(res));
    err = (Array.isArray(body) ? body[0] : body)?.error; // some Google endpoints wrap it in a list
  } catch {}
  const named = isObject(err) && [err.code, err.status, err.message].some((v) => v);
  const code = [err?.status, err?.code].find((v) => typeof v === "string" && /^\w{1,60}$/.test(v));
  const e = new ProviderError(
    code ? code.toUpperCase() : res.status === 429 ? "RESOURCE_EXHAUSTED" : "HTTP_ERROR",
    scrub(`Google ${what} failed: HTTP ${res.status} ${err?.message ?? ""}`, ctx).trim(),
    { httpStatus: res.status, retryable: res.status === 429 || res.status >= 500 },
  );
  e.refused = Boolean(named) && REFUSED.has(res.status);
  // Google's own "not found": the job, or its clip, was deleted or has expired.
  e.gone = Boolean(named) && goneFrom(res.status, "poll", true);
  return e;
}

/** A job number that can go into an address, or null. */
export const jobNumber = (id) =>
  typeof id === "string" && id.length <= MAX_ID && /^[!-~]*\w[!-~]*$/.test(id) ? id : null;

// Google's documented statuses. Any other is "unknown": a job in a state this code does not know is
// neither still in flight nor finished.
const STATE = {
  queued: "pending",
  in_progress: "running",
  completed: "succeeded",
  failed: "failed",
  incomplete: "failed",
  budget_exceeded: "failed",
  cancelled: "cancelled",
};

const videoParts = (j) =>
  (Array.isArray(j.steps) ? j.steps : [])
    .filter((s) => s?.type === "model_output" && Array.isArray(s.content))
    .flatMap((s) => s.content)
    .filter((c) => c?.type === "video");

function errorOf(j, ctx) {
  const e = [...(Array.isArray(j.errors) ? j.errors : []), j.error].find(isObject);
  if (e) return { code: scrub(e.code ?? e.status ?? "ERROR", ctx), message: scrub(e.message, ctx) };
  if (STATE[j.status] !== "failed") return null;
  return { code: "NO_REASON", message: `Google ended the job as "${j.status}" without a reason` };
}

/** A polled job as { state, error, video, usage }; `video` is { data } or { uri }, else null. */
export function readJob(j, ctx) {
  if (!j || typeof j.status !== "string")
    throw new ProviderError("BAD_ANSWER", "Google's answer names no job status");
  const state = Object.hasOwn(STATE, j.status) ? STATE[j.status] : "unknown";
  if (state !== "succeeded") return { state, error: errorOf(j, ctx), video: null, usage: null };
  const parts = videoParts(j);
  const usage = isObject(j.usage) ? j.usage : null;
  const video = parts
    .map(({ data, uri }) => {
      if (typeof data === "string" && data) return { data };
      return typeof uri === "string" && uri ? { uri } : null;
    })
    .find(Boolean);
  if (video) return { state, error: null, video, usage };
  // A video in a form this code cannot read is still a paid video: never "failed", so a person looks.
  if (parts.length) return { state: "unknown", error: null, video: null, usage };
  const error = { code: "NO_VIDEO", message: "Google finished the job without a video" };
  return { state: "failed", error, video: null, usage };
}

/** Do these bytes start like an MP4? */
export const isMp4 = (bytes) => bytes.length > 12 && bytes.toString("latin1", 4, 8) === "ftyp";
