// The WIRE half of the upload surface. companion-serve's readBody() accumulates a string and
// caps at 64KB; widening it would make a load-bearing shared function unsafe for every other
// route, so this is a separate handler and readBody() is never called from here.
//
// This module streams attacker-controlled bytes to a staging file under the store's own tmp/,
// enforcing the byte cap, the declared length, the magic bytes and two timeouts. It NEVER
// decodes an image and NEVER touches the store — sprite-studio-upload.mjs's promoteUpload does
// both, on the staging file this one produced. Every failure here clears that file.
import { randomUUID } from "node:crypto";
import { createWriteStream, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { assertContained, StoreError } from "./sprite-studio-ids.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import {
  acceptedType,
  limitsFromEnv,
  MAGIC_PEEK,
  sniffImage,
  UPLOAD_TIMEOUTS,
} from "./sprite-studio-upload-limits.mjs";

export const STAGED_EXT = ".part";

/** Unlink a staging file, best effort — cleanup must never mask the error that caused it. */
export const rmStaged = (path) => {
  // Windows can report EBUSY for a beat after the handle closes; retries make it reliable.
  try {
    rmSync(path, { force: true, maxRetries: 5, retryDelay: 20 });
  } catch {}
};

/** Decimal digits only: Number() reads "0x400", "1e3" and " 10 ", a proxy may not. */
function declaredLength(header, maxBytes) {
  if (typeof header !== "string" || !/^\d+$/.test(header))
    throw new StoreError(
      "LENGTH_REQUIRED",
      "an explicit decimal Content-Length is required; a chunked upload is refused",
    );
  const n = Number(header);
  if (!Number.isSafeInteger(n) || n <= 0)
    throw new StoreError("LENGTH_REQUIRED", "Content-Length must be a positive byte count");
  if (n > maxBytes)
    throw new StoreError(
      "UPLOAD_TOO_LARGE",
      `the declared body exceeds the cap of ${maxBytes} bytes`,
    );
  return n;
}

/**
 * Stream a request body into a staging file. Resolves `{ tmpPath, bytes }`; the caller owns
 * that file from then on and must promote or discard it.
 *
 * No rejection carries the staging path, the store root or the request's own bytes back to the
 * wire — every message here names a limit and nothing else.
 */
export function receiveUpload(req, opts = {}, deps = {}) {
  const { createStream = createWriteStream } = deps;
  const {
    root,
    limits = limitsFromEnv(),
    idleMs = UPLOAD_TIMEOUTS.idleMs,
    totalMs = UPLOAD_TIMEOUTS.totalMs,
    limiter,
    characterId,
    // A mid-stream rejection used to destroy the request unconditionally, which for a real
    // IncomingMessage tears down the socket — so the route's res.writeHead(413) had nowhere to
    // go and every careful non-leaking rejection message reached the client as a connection
    // reset with no body. The default is now to STOP READING and leave the socket alive for the
    // route to answer on; a caller that genuinely wants the old behaviour opts in.
    destroyOnFail = false,
    // The accepted content types and the magic-byte sniffer are the IMAGE ones unless a route for
    // another media family passes its own; the streaming, caps and cleanup are identical.
    acceptType = acceptedType,
    sniff = sniffImage,
    typeError = "only image/png and image/jpeg are accepted",
  } = opts;
  const headers = req?.headers ?? {};
  const want = acceptType(headers["content-type"]);
  if (!want) return Promise.reject(new StoreError("BAD_CONTENT_TYPE", typeError));
  let declared;
  try {
    declared = declaredLength(headers["content-length"], limits.maxBytes);
    // Taking the limiter as a parameter and spending it HERE — before a socket is drained or a
    // file is created — is what makes the hourly cap enforced by code rather than by a route
    // author remembering a sentence. Skipping it is now the deliberate act (omit `limiter`),
    // not the default.
    if (limiter) {
      if (typeof characterId !== "string" || characterId.length === 0)
        throw new StoreError("BAD_FIELD", "a characterId is required when a rate limiter is given");
      limiter.check(characterId);
    }
  } catch (e) {
    return Promise.reject(e);
  }

  // Everything before the Promise is inside it: a caller holds a promise, so a bad root must
  // arrive as a rejection, never as a synchronous throw past its .catch().
  let tmpPath;
  try {
    const p = paths(root);
    mkdirSync(p.tmp, { recursive: true });
    // A fresh UUID per request: two concurrent uploads can never name the same staging file,
    // and the name carries nothing a caller supplied. Containment is re-asserted rather than
    // inherited, so a symlinked tmp/ cannot place the write outside the store.
    tmpPath = assertContained(root, join(p.tmp, `${randomUUID()}${STAGED_EXT}`));
  } catch (e) {
    return Promise.reject(e);
  }

  return new Promise((resolve, reject) => {
    const sink = createStream(tmpPath);
    // Three flags, not one. `done` is the promise; `closing` is a failure already in flight;
    // `finishing` is the success path already in flight. One flag conflates them, and a write
    // error raised while the sink FLUSHES then settles nothing at all - the request hangs
    // forever holding a socket and a staging file. That is the case `finishing` exists for.
    let done = false;
    let closing = false;
    let finishing = false;
    let seen = 0;
    let head = Buffer.alloc(0);
    let magicChecked = false;
    let idleTimer = null;
    let totalTimer = null;
    let sinkClosed = false;
    let onSinkClosed = null;

    sink.on("close", () => {
      sinkClosed = true;
      const fn = onSinkClosed;
      onSinkClosed = null;
      if (fn) fn();
    });

    const detach = () => {
      clearTimeout(idleTimer);
      clearTimeout(totalTimer);
      req.off?.("data", onData);
      req.off?.("end", onEnd);
      req.off?.("error", onError);
      req.off?.("close", onClose);
    };

    // The staging file is unlinked only after the sink's handle is CLOSED, and the promise
    // settles only after the unlink — so a caller that inspects tmp/ the moment its await
    // returns sees an empty directory, on Windows too.
    const fail = (err) => {
      if (done || closing || finishing) return;
      closing = true;
      detach();
      stopReading();
      const finish = () => {
        rmStaged(tmpPath);
        done = true;
        reject(err);
      };
      if (sinkClosed) finish();
      else {
        onSinkClosed = finish;
        sink.destroy();
      }
    };

    // Not `req.destroy()`: that tears down the socket and the route can then send nothing. Stop
    // consuming instead — a paused, unlistened stream applies backpressure at the socket — and
    // let the caller respond and close. `destroyOnFail` restores the hard teardown.
    const stopReading = () => {
      try {
        req.pause?.();
        if (destroyOnFail) req.destroy?.();
      } catch {}
    };

    const bumpIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(
        () => fail(new StoreError("UPLOAD_TIMEOUT", `no upload data for ${idleMs}ms`)),
        idleMs,
      );
    };

    function onData(raw) {
      if (done || closing || finishing) return;
      bumpIdle();
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      seen += chunk.length;
      // Both caps, not one: the declared length is what this request promised, maxBytes is what
      // the surface allows regardless of what any header said.
      if (seen > declared)
        return fail(
          new StoreError("UPLOAD_TOO_LARGE", "the body exceeded its declared Content-Length"),
        );
      // There is deliberately no second `seen > limits.maxBytes` check here. declaredLength has
      // already refused any declared length above the cap from this same `limits` object, and
      // `seen > declared` above fires first, so such a branch can never execute — it would be an
      // untestable line that reads like a control. The cap is enforced in the prologue.
      if (!magicChecked) {
        // Keep at most MAGIC_PEEK bytes: a first chunk the size of the whole body would
        // otherwise be copied and held for the life of the request.
        head = Buffer.concat([head, chunk.subarray(0, MAGIC_PEEK - head.length)]);
        if (head.length >= MAGIC_PEEK) {
          magicChecked = true;
          if (sniff(head) !== want)
            return fail(new StoreError("BAD_MAGIC", `the body's magic bytes are not ${want}`));
        }
      }
      // Honour backpressure: without this a fast producer buffers the whole body in the write
      // stream's queue, which is exactly the memory the streaming design exists to avoid.
      if (!sink.write(chunk)) {
        req.pause?.();
        sink.once("drain", () => {
          if (!(done || closing || finishing)) req.resume?.();
        });
      }
    }

    function onEnd() {
      if (done || closing || finishing) return;
      // A body shorter than MAGIC_PEEK never reached the check above.
      if (!magicChecked && sniff(head) !== want)
        return fail(
          new StoreError("BAD_MAGIC", "the body is too short to carry image magic bytes"),
        );
      // A body that stops short of its declared length is a truncated upload, not a small one:
      // accepting it would let a half-written image be promoted as if it were whole.
      if (seen !== declared)
        return fail(
          new StoreError("UPLOAD_TRUNCATED", "the body ended before its declared Content-Length"),
        );
      finishing = true;
      detach();
      sink.end(() => {
        if (done) return;
        done = true;
        resolve({ tmpPath, bytes: seen });
      });
    }

    const aborted = () =>
      fail(new StoreError("UPLOAD_ABORTED", "the upload ended before the body was complete"));
    function onError() {
      aborted();
    }
    function onClose() {
      aborted();
    }

    // Deliberately NOT routed through fail(): a staging write can fail while the success path
    // is already flushing, and fail() refuses to act then. This is the one settle path allowed
    // to override `finishing`.
    sink.on("error", () => {
      if (done || closing) return;
      closing = true;
      finishing = false;
      detach();
      stopReading();
      rmStaged(tmpPath);
      done = true;
      reject(new StoreError("UPLOAD_WRITE_FAILED", "the upload could not be staged"));
    });
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("close", onClose);
    bumpIdle();
    totalTimer = setTimeout(
      () => fail(new StoreError("UPLOAD_TIMEOUT", `the upload exceeded ${totalMs}ms`)),
      totalMs,
    );
  });
}
