// Video fields of the gallery's item and list routes (plan 2026-11-20 §5, §10, G6).
//
//   itemMedia(state, rec) -> {} | { spritesMode } (a PNG, G7) | { video, rev, poster?, untrusted: { sidecar? } }
//     For a video record whose file is on disk with the recorded bytes (the caller checks missing /
//     changed first): videoMeta (ffprobe, else MP4 boxes; cached by sha256), the presentation rev
//     its poster URL needs, the no-poster flag when ffmpeg is missing, and the sidecar provenance
//     returned UNDER `untrusted` (project-written text, never verified).
//   withVideoFields(state, items) -> items
//     Each video item gains `durationSec` (the metadata cache, else the MP4 boxes of a primary copy
//     whose census size/mtime still match the sha256: never a probe on a list) and `poster` with the
//     no-poster flag when ffmpeg is missing. Other items are returned unchanged. NO per-item file
//     I/O on a warm list: the duration is a list fact (art-gallery-list-facts.mjs), and the ffmpeg
//     check never spawns inside a list — it runs once, async, and the flag shows from the next list.
//   `state` is the gallery API's per-home state: { repoRoot (the home), cache, view() }.
//   setPosterSeams({ ffmpeg, probe }) / posterSeams(): the test seams the item, list and preview
//     routes share (ffmpeg null = missing, a function = present; undefined = the real tools).
import * as fs from "node:fs";
import { fact, setFact } from "./art-gallery-list-facts.mjs";
import { modelItemMedia, withModelFields } from "./art-gallery-model-media.mjs";
import { resolveSafe } from "./art-gallery-safe.mjs";
import { revOf, servingOf } from "./art-gallery-versions.mjs";
import { pathKey } from "./art-registry.mjs";
import { sidecarProvenance } from "./art-sidecar-provenance.mjs";
import { videoMeta, videoMetaPath } from "./art-video-meta.mjs";
import { ffmpegBinAsync } from "./art-video-poster.mjs";
import { ffmpegPreflight, installHint } from "./jen-frames-ffmpeg.mjs";
import { openModeOf } from "./sprite-record-index.mjs";

let seams = {};
export const setPosterSeams = (next) => {
  seams = next && typeof next === "object" ? { ...next } : {};
};
/** The options posterFor / videoMeta take: only the seams that are set. */
export function posterSeams() {
  const out = {};
  if (seams.ffmpeg !== undefined) out.ffmpeg = seams.ffmpeg;
  if (seams.probe !== undefined) out.probe = seams.probe;
  return out;
}

let detected; // { ok, hint } once ffmpegPreflight (or the async lookup) has answered
let detecting = false;

/** The ffmpeg check without blocking: the poster module's async lookup (one per process). */
function detectInBackground() {
  if (detected !== undefined || detecting) return;
  detecting = true;
  ffmpegBinAsync().then((bin) => {
    detected ??= bin ? { ok: true } : { ok: false, hint: installHint() };
  });
}

/** null = present (or, with `wait: false`, not known yet); else the no-poster flag. */
function noPoster({ wait = true } = {}) {
  let ff;
  if (seams.ffmpeg === null) ff = { ok: false };
  else if (typeof seams.ffmpeg === "function") ff = { ok: true };
  else {
    if (detected === undefined && !wait) {
      detectInBackground();
      return null;
    }
    if (detected === undefined) {
      const pre = ffmpegPreflight(); // the item route: once per process, unless the async probe won
      detected = pre.ok ? { ok: true } : { ok: false, hint: pre.hint };
    }
    ff = detected;
  }
  return ff.ok ? null : { none: "ffmpeg-missing", ...(ff.hint ? { hint: ff.hint } : {}) };
}

/** A PNG's "Open in Sprites" mode (sprite | adopt | start): the drawer says Animate for a still. */
function spritesModeOf(home, f) {
  if (f?.kind !== "image" || !/\.png$/i.test(String(f.path ?? ""))) return {};
  try {
    return { spritesMode: openModeOf(home, { rel: f.path }).mode };
  } catch {
    return {};
  }
}

export function itemMedia(state, rec) {
  const f = rec?.file;
  if (f?.kind === "image") return spritesModeOf(state.repoRoot, f);
  if (f?.kind === "model") return modelItemMedia(state, rec); // art-gallery-model-media.mjs
  if (f?.kind !== "video" || typeof f.path !== "string" || !f.sha256) return {};
  const home = state.repoRoot;
  const r = resolveSafe(home, f.path);
  if (r.err) return {};
  const { probe } = posterSeams();
  const out = { video: videoMeta(home, r.abs, f.sha256, probe !== undefined ? { probe } : {}) };
  setFact(durationKey(home, f.path, f.sha256), durationIn(out.video)); // the next list shows it
  const view = state.view?.();
  if (view) {
    const serving = servingOf(view, pathKey(f.path), f.sha256) ?? view.main;
    out.rev = revOf(view, serving, f.path, f.sha256);
  }
  const none = noPoster();
  if (none) out.poster = none;
  const sidecar = sidecarProvenance(r.abs);
  return { ...out, untrusted: sidecar ? { sidecar } : {} };
}

const durationKey = (home, rel, sha) => `duration\0${home}\0${rel}\0${sha ?? ""}`;
const durationIn = (meta) => (typeof meta?.durationSec === "number" ? meta.durationSec : null);

/** The cached metadata for some bytes, without touching any copy of them. */
function cachedMeta(home, sha) {
  const path = videoMetaPath(home, sha);
  try {
    return path ? JSON.parse(fs.readFileSync(path, "utf8")) : null;
  } catch {
    return null;
  }
}

function durationOf(home, it, cache) {
  const c = cache?.get(pathKey(it.path));
  const sha = it.sha256 ?? c?.sha256;
  if (!sha) return null;
  const r = resolveSafe(home, it.path);
  // Only a primary copy that is still these bytes is read; otherwise only the cache can answer.
  const same = !r.err && c?.sha256 === sha && c.size === r.st.size && c.mtimeMs === r.st.mtimeMs;
  const meta = same ? videoMeta(home, r.abs, sha, { probe: null }) : cachedMeta(home, sha);
  return durationIn(meta);
}

export function withVideoFields(state, items) {
  return withModelFields(state, withClipFields(state, items)); // models: triangles from the cache
}

function withClipFields(state, items) {
  if (!Array.isArray(items) || !items.some((it) => it?.kind === "video")) return items;
  const none = noPoster({ wait: false });
  const home = state.repoRoot;
  return items.map((it) => {
    if (it?.kind !== "video" || typeof it.path !== "string") return it;
    const key = durationKey(home, it.path, it.sha256);
    const durationSec = fact(key, () => durationOf(home, it, state.cache));
    const extra = {
      ...(durationSec != null ? { durationSec } : {}),
      ...(none ? { poster: none } : {}),
    };
    return { ...it, ...extra };
  });
}
