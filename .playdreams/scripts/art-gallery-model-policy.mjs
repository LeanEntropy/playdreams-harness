// The gallery's 3D-model serving policy (plan 2026-12-09 §6.1): no request path reads or hashes a
// model whole on the host thread. The legacy byte routes (file, version, branch blob) refuse a model
// and point at the stream ticket; the preview route answers a model's thumbnail or "not rendered",
// never the model's bytes.
//
//   isModelPath(rel) -> boolean
//   streamOnly(res, method)  409 STREAM_ONLY
//   noThumbnail(res, method, none)  404 NO_POSTER { none: "not-rendered" | "branch-only" | ... }
import { reply } from "./art-gallery-safe.mjs";
import { mediaKindOf } from "./art-registry-media.mjs";

export const isModelPath = (rel) => mediaKindOf(String(rel ?? "")) === "model";

export const streamOnly = (res, method) =>
  reply(res, method, 409, {
    ok: false,
    code: "STREAM_ONLY",
    error: "3D models are never sent whole: the viewer loads them through a stream ticket",
  });

export const noThumbnail = (res, method, none = "not-rendered") =>
  reply(res, method, 404, {
    ok: false,
    code: "NO_POSTER",
    error: "no thumbnail for this model yet",
    none,
  });
