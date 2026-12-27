/**
 * What a poll or download error says about the job itself: true for the provider's own "not found",
 * a reason for a clip its storage no longer gives, else false (sprite-studio-take-wait.mjs).
 */
export function goneFrom(status, what, own) {
  if (what === "download")
    return [403, 404, 410].includes(status) && "the provider's copy of the video has expired";
  return own && (status === 404 || status === 410);
}

// The typed error every video adapter throws, for every path that must fail loudly rather than
// resolve to a silent zero-spend or a fabricated success. `code` is machine-readable;
// httpStatus/retryable annotate provider failures. `preNetwork` marks a refusal that provably
// happened before any fetch, so the take lifecycle may release its reservation
// (sprite-studio-take-submit.mjs). Each adapter subclasses it with its own providerId.
export class ProviderError extends Error {
  constructor(code, message, { field, httpStatus, retryable, preNetwork } = {}) {
    super(message);
    this.name = "ProviderError";
    this.code = code;
    if (field !== undefined) this.field = field;
    if (httpStatus !== undefined) this.httpStatus = httpStatus;
    if (retryable !== undefined) this.retryable = retryable;
    if (preNetwork === true) this.preNetwork = true;
  }
}
