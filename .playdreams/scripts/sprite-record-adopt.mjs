// Adopt an existing sheet into a sprite record (plan 2026-11-20 §6.4). adoptHints reads where the
// sheet's frames are recorded, in the plan's order: the studio's .sheet.json / .neutral.json, an
// Aseprite JSON, a Godot SpriteFrames, a TexturePacker / Phaser atlas JSON, a same-stem grid JSON,
// a Godot config resource grid, a Unity .meta; null means the owner gives the grid. adoptSheet
// crops the frames into the record's pool and records the sheet in `adoptedFrom`; the sheet itself
// is never written. Hints may arrive from a page, so adoptSheet checks them against the real pixels.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { relative, resolve } from "node:path";
import { escapesDir } from "./lib/win-cmd.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { configHint, godotDocs, spriteFramesHint } from "./sprite-record-adopt-godot.mjs";
import {
  asepriteHint,
  atlasHint,
  besideJson,
  gridJsonHint,
  sheetJson,
  unityHint,
} from "./sprite-record-adopt-sources.mjs";
import {
  ADOPT_VIA,
  DIRECTIONS,
  frameIdOf,
  MAX_DURATION_MS,
  SPRITE_FORMAT,
  SPRITE_VERSION,
  validateSprite,
} from "./sprite-record-schema.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";

const MAX_RECTS = 1024;
const hash = (buf) => createHash("sha256").update(buf).digest("hex");
const fail = (code, message) => {
  throw new StoreError(code, message);
};
const badHints = (message) => fail("BAD_HINTS", message);
const isInt = (v, min) => Number.isInteger(v) && v >= min;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** `rel` under `root`: { abs, rel } with forward slashes; PATH_ESCAPE when it leaves the root. */
function inside(root, rel) {
  const abs = resolve(root, String(rel ?? ""));
  const r = relative(resolve(root), abs);
  if (!r || escapesDir(r)) fail("PATH_ESCAPE", `"${rel}" leaves the project`);
  return { abs, rel: r.replaceAll("\\", "/") };
}

/** A PNG's pixel size from its IHDR, without decoding it. */
function pngSize(buf) {
  if (buf.length < 24 || buf.toString("latin1", 12, 16) !== "IHDR")
    fail("BAD_SHEET", "the sheet is not a PNG");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

const fits = (rects, size) =>
  Array.isArray(rects) &&
  rects.length > 0 &&
  rects.every((r) => r.x >= 0 && r.y >= 0 && r.x + r.w <= size.width && r.y + r.h <= size.height);

/**
 * adoptHints(root, rel, { fsLike }) → { source, from, rects, states: [{ name, frames, fps, loop,
 * direction, repeat, durations }] } | null. `frames` index `rects`; `durations` are ms per frame.
 */
export function adoptHints(root, rel, { fsLike = nodeFs } = {}) {
  const p = inside(root, rel);
  const size = pngSize(fsLike.readFileSync(p.abs));
  const base = resolve(root).replaceAll("\\", "/");
  let json = null;
  const beside = () => {
    json ??= besideJson(fsLike, base, p.rel);
    return json;
  };
  let godot;
  const docs = () => {
    if (godot === undefined) godot = godotDocs(fsLike, base, p.rel);
    return godot;
  };
  const readers = [
    () => sheetJson(fsLike, base, p.rel, size),
    () => asepriteHint(beside()),
    () => spriteFramesHint(docs()),
    () => atlasHint(beside(), p.rel),
    () =>
      gridJsonHint(
        beside().filter((c) => c.same),
        size,
      ),
    () => configHint(docs(), p.rel, size),
    () => unityHint(fsLike, base, p.rel, size),
  ];
  for (const read of readers) {
    const h = read();
    if (h && fits(h.rects, size) && h.states.length) return h;
  }
  return null;
}

/** The hints as adoptSheet trusts them: checked against the sheet's real size. */
function checkHints(h, size) {
  if (!isObj(h)) badHints("hints must be an object");
  if (!ADOPT_VIA.includes(h.source)) badHints(`unknown grid source ${JSON.stringify(h.source)}`);
  if (!Array.isArray(h.rects) || h.rects.length === 0 || h.rects.length > MAX_RECTS)
    badHints(`rects must be a list of 1-${MAX_RECTS} rectangles`);
  for (const r of h.rects)
    if (!isObj(r) || !isInt(r.x, 0) || !isInt(r.y, 0) || !isInt(r.w, 1) || !isInt(r.h, 1))
      badHints("every rect needs integer x, y >= 0 and w, h >= 1");
  if (!fits(h.rects, size)) badHints("a rect falls outside the sheet");
  if (!Array.isArray(h.states) || h.states.length === 0)
    badHints("states must be a non-empty list");
  const names = new Set();
  for (const s of h.states) {
    if (!isObj(s) || typeof s.name !== "string" || !s.name.trim()) badHints("a state has no name");
    if (names.has(s.name)) badHints(`two states are named "${s.name}"`);
    names.add(s.name);
    if (!(typeof s.fps === "number" && s.fps > 0 && s.fps <= 1000)) badHints("fps must be 0-1000");
    if (typeof s.loop !== "boolean") badHints("loop must be a boolean");
    if (s.direction != null && !DIRECTIONS.includes(s.direction)) badHints("unknown direction");
    if (s.repeat != null && !isInt(s.repeat, 0)) badHints("repeat must be null or an integer");
    if (!Array.isArray(s.frames) || s.frames.length === 0) badHints("a state has no frames");
    for (const i of s.frames)
      if (!isInt(i, 0) || i >= h.rects.length) badHints(`frame index ${i} names no rect`);
    const d = s.durations;
    if (d != null && (!Array.isArray(d) || d.length !== s.frames.length))
      badHints("durations must give one value per frame");
    for (const v of d ?? [])
      if (!Number.isInteger(v) || v < 1 || v > MAX_DURATION_MS)
        badHints(`a duration must be an integer 1..${MAX_DURATION_MS} ms`);
  }
}

function crop(img, r) {
  const data = Buffer.alloc(r.w * r.h * 4);
  for (let y = 0; y < r.h; y++) {
    const at = ((r.y + y) * img.width + r.x) * 4;
    img.data.copy(data, y * r.w * 4, at, at + r.w * 4);
  }
  return encodePng({ width: r.w, height: r.h, data });
}

/** The picked clip as a record source; `id` reuses a prior source with the same bytes. */
function linkClip(clip, sources) {
  if (!clip) return null;
  const same = Object.entries(sources).find(([, s]) => s.sha256 === clip.sha256)?.[0];
  let id = same;
  for (let n = 1; !id; n++) if (!(`s${n}` in sources)) id = `s${n}`;
  sources[id] = {
    kind: "video",
    path: clip.path,
    sha256: clip.sha256,
    artId: clip.artId ?? null,
    container: clip.container ?? null,
    codec: clip.codec ?? null,
    width: clip.width ?? null,
    height: clip.height ?? null,
    durationSec: clip.durationSec ?? null,
    fps: clip.fps ?? null,
    frameCount: clip.frameCount ?? null,
    generation: clip.generation ?? null,
  };
  return id;
}

/**
 * adoptSheet(root, rel, hints, { id, displayName, kind, sourceClip, prior, fsLike }) →
 * { doc, frames: Map<frameId, Buffer> }. `prior` re-adopts into that record: its id, rev, identity
 * and lineage stay, a state of the same name keeps its events, pivot and clip link, and the
 * `adoptedFrom` entry for this sheet is replaced. `sourceClip` = { path, sha256, inSec?, outSec?,
 * sampledFps?, ...video meta } links a clip to every state.
 */
export function adoptSheet(root, rel, hints, opts = {}) {
  const { id, displayName, kind = "character", sourceClip = null, prior = null } = opts;
  const fs = opts.fsLike ?? nodeFs;
  const p = inside(root, rel);
  const bytes = fs.readFileSync(p.abs);
  const size = pngSize(bytes);
  checkHints(hints, size);
  const img = decodePng(bytes);
  const pool = {};
  const frames = new Map();
  const idOfRect = new Map();
  const frameOf = (i) => {
    if (idOfRect.has(i)) return idOfRect.get(i);
    const buf = crop(img, hints.rects[i]);
    const sha256 = hash(buf);
    const fid = frameIdOf(sha256);
    if (frames.has(fid) && !frames.get(fid).equals(buf))
      fail("FRAME_COLLISION", `two different frames share the id ${fid}`);
    frames.set(fid, buf);
    const { w, h } = hints.rects[i];
    pool[fid] = { file: `frames/${fid}.png`, sha256, w, h, from: null, trim: null };
    idOfRect.set(i, fid);
    return fid;
  };
  const sources = structuredClone(prior?.sources ?? {});
  const clipId = linkClip(sourceClip, sources);
  const states = hints.states.map((s) => {
    const old = prior?.states.find((o) => o.name === s.name);
    const fps = s.fps;
    const entries = s.frames.map((i, j) => ({
      frame: frameOf(i),
      durationMs: s.durations?.[j] ?? Math.max(1, Math.round(1000 / fps)),
    }));
    let source = old?.source && old.source.ref in sources ? old.source : null;
    if (clipId && Number.isFinite(sourceClip.inSec) && Number.isFinite(sourceClip.outSec))
      source = {
        ref: clipId,
        inSec: sourceClip.inSec,
        outSec: sourceClip.outSec,
        sampledFps: sourceClip.sampledFps ?? sourceClip.fps ?? fps,
        cleanRecipeHash: null,
      };
    const loop = s.loop;
    return {
      name: s.name,
      loop,
      repeat: loop ? null : (s.repeat ?? null),
      direction: s.direction ?? "forward",
      fps,
      source,
      frames: entries,
      events: (old?.events ?? []).filter((e) => e.pos < entries.length),
      pivot: old?.pivot ?? null,
    };
  });
  const used = Object.values(pool);
  const canvas = {
    width: Math.max(...used.map((f) => f.w)),
    height: Math.max(...used.map((f) => f.h)),
  };
  const entry = { path: p.rel, sha256: hash(bytes), via: hints.source };
  const adoptedFrom = [...(prior?.adoptedFrom ?? []).filter((a) => a.path !== p.rel), entry];
  const fresh = {
    format: SPRITE_FORMAT,
    version: SPRITE_VERSION,
    id,
    rev: 0,
    displayName: displayName ?? id,
    kind,
    pivot: { x: 0.5, y: 0.5, anchorType: "center" },
    pixelsPerUnit: null,
    identity: { reference: null, descriptor: "", styleNotes: "" },
    exports: [],
    lineage: { parents: [], createdAt: null, updatedAt: null, actor: {} },
    cost: { totalUsd: 0 },
  };
  const doc = {
    ...(prior ? structuredClone(prior) : fresh),
    canvas,
    sources,
    frames: pool,
    states,
    adoptedFrom,
  };
  return { doc: validateSprite(doc), frames };
}
