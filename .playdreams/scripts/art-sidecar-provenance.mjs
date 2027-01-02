// Sidecar provenance for clips made by project tools (plan 2026-11-20 §5, G6).
//
//   sidecarProvenance(abs, { fsLike }) -> { from, fields } | null
//     Reads `<stem>.json`, else `run.json`, in the clip's own folder: a regular file (no link) of at
//     most 64 KB that parses to a JSON object. Only the whitelisted keys are kept, and only as
//     strings (capped), finite numbers or booleans; `service` is the recorded service, else the
//     recorded provider, else the host of a recorded http(s) status/result URL. `from` is the
//     sidecar's file name, never a path. Null when nothing qualifies.
// The text is project-written and unverified: callers return it under `untrusted` and escape it.
import * as nodeFs from "node:fs";
import { basename, dirname, extname, join, relative } from "node:path";
import { escapesDir } from "./lib/win-cmd.mjs";

export const SIDECAR_MAX_BYTES = 64 * 1024;
export const SIDECAR_KEYS = Object.freeze(
  "model provider service prompt negativePrompt seed durationSec resolution costUsd estCostUsd jobId requestId at".split(
    " ",
  ),
);
const MAX_TEXT = 4000;
const URL_KEYS = ["statusUrl", "resultUrl", "status_url", "result_url"];

function readDoc(dir, name, fs) {
  const abs = join(dir, name);
  if (escapesDir(relative(dir, abs))) return null;
  try {
    const st = fs.lstatSync(abs);
    if (!st.isFile() || st.size > SIDECAR_MAX_BYTES) return null;
    const doc = JSON.parse(fs.readFileSync(abs, "utf8"));
    return doc && typeof doc === "object" && !Array.isArray(doc) ? doc : null;
  } catch {
    return null;
  }
}

function clean(v) {
  if (typeof v === "string") return v.length ? v.slice(0, MAX_TEXT) : undefined;
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "boolean") return v;
  return undefined;
}

function hostOf(doc) {
  const nested = doc.statusBody && typeof doc.statusBody === "object" ? doc.statusBody : {};
  for (const src of [doc, nested])
    for (const k of URL_KEYS) {
      if (typeof src[k] !== "string") continue;
      try {
        const u = new URL(src[k]);
        if ((u.protocol === "https:" || u.protocol === "http:") && u.hostname) return u.hostname;
      } catch {}
    }
  return undefined;
}

function fieldsOf(doc) {
  const out = {};
  for (const k of SIDECAR_KEYS) {
    const v = clean(doc[k]);
    if (v !== undefined) out[k] = v;
  }
  if (out.service === undefined) {
    const service = typeof out.provider === "string" ? out.provider : hostOf(doc);
    if (service) out.service = service.slice(0, MAX_TEXT);
  }
  return out;
}

export function sidecarProvenance(abs, { fsLike = nodeFs } = {}) {
  const dir = dirname(String(abs));
  const stem = basename(String(abs), extname(String(abs)));
  for (const name of [`${stem}.json`, "run.json"]) {
    const doc = readDoc(dir, name, fsLike);
    if (!doc) continue;
    const fields = fieldsOf(doc);
    if (Object.keys(fields).length) return { from: name, fields };
  }
  return null;
}
