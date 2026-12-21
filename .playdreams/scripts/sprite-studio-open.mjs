// "Open from gallery" on the Sprites page: the ONE catalog the picker lists and the ONE resolver
// from a picked id to a file. Pure over the art registry (which already rescans the project's art)
// and the image collection; no config, no project module. The page and agents only ever send ids
// (artId, i-NNN or a `seq:` id); every path comes from the registry or the collection, then passes
// the art-gen containment helper (art-gen-paths.mjs) and the gallery's realpath check.
//
// Kinds:  clip      a registered video (mp4/mov/webm) -> frames of a new take
//         sheet     a registered PNG, with or without sheet metadata -> the sheet editor
//         sequence  a registered frame set, or numbered PNGs in one folder (frame_001.png ...)
//         image     a registered PNG or a collection image -> a start/end frame
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { CATEGORIES, legacyCategory } from "./art-categories.mjs";
import { resolveSafe } from "./art-gallery-api.mjs";
import { categoryContext } from "./art-gallery-categories.mjs";
import { locationOf, memberFiles } from "./art-gallery-query.mjs";
import { pendingOf, versionsView } from "./art-gallery-versions.mjs";
import { safeRepoPath } from "./art-gen-paths.mjs";
import { loadIndex } from "./art-registry.mjs";
import { locationContext } from "./art-registry-media.mjs";
import { projectIdentity } from "./lib/art-project.mjs";
import { openModeOf } from "./sprite-record-index.mjs";
import { listImages, readImage } from "./sprite-studio-collection.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { paths } from "./sprite-studio-paths.mjs";

export const ACCEPTS = Object.freeze({
  clip: ["clip"],
  sheet: ["sheet", "sequence"],
  image: ["image"],
  motion: ["clip", "sheet", "sequence"],
  all: ["clip", "sheet", "sequence", "image"],
});
export const CLIP_EXTS = Object.freeze([".mp4", ".mov", ".webm"]);
const ART_ID_RE = /^[A-Za-z0-9-]{1,100}$/;
const IMAGE_ID_RE = /^i-\d{3,6}$/;
const SEQ_RE = /^seq:[A-Za-z0-9-]{1,100}$/;
// A numbered frame: a name, an optional separator, then at least two digits.
const NUMBERED = /^(.*?)[_-]?(\d{2,})\.png$/i;
const MAX_ITEMS = 500;

const refuse = (code, message) => {
  throw new StoreError(code, message);
};
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const extOf = (p) => extname(String(p)).toLowerCase();
const fwd = (p) => String(p).split("\\").join("/");

/** The metadata file recorded beside a sheet PNG, or null (`<stem>.sheet.json`, `.neutral.json`). */
export function sheetMetaPath(abs) {
  const stem = join(dirname(abs), basename(abs, extname(abs)));
  for (const suffix of [".sheet.json", ".neutral.json"])
    if (existsSync(`${stem}${suffix}`)) return `${stem}${suffix}`;
  return null;
}

function registryItem(rec, loc) {
  const kind = rec.file?.kind;
  const p = rec.file?.path ?? "";
  const base = {
    source: "gallery",
    artId: rec.artId,
    path: p,
    folder: fwd(dirname(p)),
    name: rec.label ?? basename(p),
    location: loc,
    w: rec.file?.w ?? null,
    h: rec.file?.h ?? null,
    thumb: `/api/art-studio/gallery/file/${rec.artId}`,
  };
  if (kind === "video" && CLIP_EXTS.includes(extOf(p)))
    return { ...base, id: rec.artId, kind: "clip", thumb: null };
  if (kind === "set") {
    const members = memberFiles(rec).filter((m) => extOf(m.path) === ".png");
    if (members.length < 2) return null;
    return { ...base, id: rec.artId, kind: "sequence", frameCount: members.length };
  }
  if (kind === "image" && extOf(p) === ".png") return { ...base, id: rec.artId, kind: "image" };
  return null;
}

// Numbered PNGs of one folder that no set record covers become one sequence entry each. The id is
// `seq:<artId of the first frame>`, so it resolves back through the registry, never a path.
function numberedSequences(images) {
  const groups = new Map();
  for (const it of images) {
    const m = NUMBERED.exec(basename(it.path));
    if (!m) continue;
    const key = `${it.folder}/${m[1].toLowerCase()}`;
    groups.set(key, [...(groups.get(key) ?? []), { it, n: Number(m[2]) }]);
  }
  const out = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.n - b.n);
    const first = list[0].it;
    const prefix = NUMBERED.exec(basename(first.path))[1] || basename(first.folder);
    out.push({
      ...first,
      id: `seq:${first.artId}`,
      kind: "sequence",
      name: `${prefix} (${list.length} frames)`,
      frameCount: list.length,
    });
  }
  return out;
}

// The Gallery's categories for the catalog's Where (art-gallery-categories.mjs), over the home and
// its project index: the same verdicts the Gallery's chips count.
function catalogCategories(repoRoot, loc) {
  const home = projectIdentity(repoRoot).home;
  let view = null;
  try {
    view = versionsView(home);
  } catch {}
  const pending = view ? (rec) => pendingOf(view, rec) : null;
  const c = categoryContext(home, { loc, pending });
  const key = { game: "inGame", marketing: "marketing", progress: "inProgress" };
  return (rec, where) => c.of(rec)[key[where]] === true;
}

/**
 * The picker's catalog: { total, items } filtered by `accept` (clip | sheet | image | all), `where`
 * (the Gallery's category: game | marketing | progress; empty = all live art; a legacy location
 * maps: build → game, wip / studio → all) and `text`.
 * Every PNG is offered as a sheet too (the editor asks for rows and columns when no metadata is
 * recorded); a still image is a start/end frame. Collection images join only for `image`/`all`.
 */
export function pickCatalog(studio, { accept = "all", where: raw = "", text = "" } = {}) {
  const kinds =
    ACCEPTS[accept] ??
    refuse("BAD_FIELD", `accept must be one of ${Object.keys(ACCEPTS).join(" | ")}`);
  const where = CATEGORIES.includes(raw) ? raw : legacyCategory(raw);
  const repoRoot = studio?.repoRoot;
  const items = [];
  if (repoRoot) {
    const ctx = locationContext(repoRoot);
    const cats = where ? catalogCategories(repoRoot, ctx) : null;
    const images = [];
    for (const rec of loadIndex(repoRoot).records.values()) {
      if (!rec?.artId || rec.supersededBy) continue;
      const loc = locationOf(rec, ctx);
      if (loc === "excluded" || (cats && !cats(rec, where))) continue;
      const it = registryItem(rec, loc);
      if (!it) continue;
      if (it.kind === "image") images.push(it);
      else items.push(it);
    }
    items.push(...numberedSequences(images));
    for (const it of images) {
      items.push(it);
      if (kinds.includes("sheet") && !kinds.includes("image")) items.push({ ...it, kind: "sheet" });
    }
  }
  if (kinds.includes("image") && studio?.root && !where)
    // studio store art: All only
    for (const r of listImages(studio.root).images)
      items.push({
        id: r.imageId,
        source: "images",
        imageId: r.imageId,
        kind: "image",
        path: null,
        folder: "Images",
        name: r.displayName ?? r.imageId,
        location: "studio",
        w: r.w ?? null,
        h: r.h ?? null,
        thumb: `/media/art-studio/image/${r.imageId}.png`,
      });
  const q = String(text ?? "")
    .trim()
    .toLowerCase();
  const hits = items.filter(
    (it) =>
      kinds.includes(it.kind) &&
      (!q || `${it.name}\n${it.path ?? ""}\n${it.id}`.toLowerCase().includes(q)),
  );
  hits.sort((a, b) => a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name));
  return { total: hits.length, items: hits.slice(0, MAX_ITEMS) };
}

/** A repo-relative path inside the repo stores, as an absolute real file. Throws BAD_PATH / NOT_FOUND. */
export function containedFile(repoRoot, rel, what = "the picked item") {
  const safe = safeRepoPath(repoRoot, rel, what); // repo-relative, no escape, no link (art-gen-paths)
  const r = resolveSafe(repoRoot, safe); // realpath equals itself, a media file, a regular file
  if (r.err === "MISSING") refuse("NOT_FOUND", `${safe} is not on disk`);
  if (r.err) refuse("BAD_PATH", `${what} is not a project media file: "${safe}"`);
  return { rel: safe, abs: r.abs };
}

function fromRegistry(repoRoot, artId) {
  if (!ART_ID_RE.test(String(artId ?? ""))) refuse("BAD_ID", "artId is not a registry art id");
  const rec = loadIndex(repoRoot).records.get(artId);
  if (!rec) refuse("NOT_FOUND", `no art "${artId}" in the registry`);
  return rec;
}

function sequenceFrames(repoRoot, rec) {
  if (rec.file?.kind === "set")
    return memberFiles(rec)
      .map((m) => m.path)
      .filter((p) => extOf(p) === ".png");
  const first = rec.file?.path ?? "";
  const m = NUMBERED.exec(basename(first));
  if (!m) refuse("BAD_FIELD", `"${first}" is not a numbered frame`);
  const folder = fwd(dirname(first));
  const prefix = m[1].toLowerCase();
  const frames = [];
  for (const r of loadIndex(repoRoot).records.values()) {
    const p = r?.file?.path;
    if (!p || r.supersededBy || r.file.kind !== "image" || fwd(dirname(p)) !== folder) continue;
    const mm = NUMBERED.exec(basename(p));
    if (mm && mm[1].toLowerCase() === prefix) frames.push({ p, n: Number(mm[2]) });
  }
  return frames.sort((a, b) => a.n - b.n).map((f) => f.p);
}

/**
 * Resolve one pick for `accept` to its file(s), contained: { kind, artId?, imageId?, rel, abs,
 * sha256, frames? }. `sel` is { artId } | { imageId } | { id } (a catalog id, `seq:` included).
 * A path is never accepted: the picker opens only what the repo stores record.
 */
export function resolvePick(studio, sel = {}, accept = "all") {
  const kinds = ACCEPTS[accept] ?? refuse("BAD_FIELD", "unknown accept");
  if (sel.path !== undefined)
    refuse("BAD_FIELD", "the picker opens registry or collection ids, never a path");
  const id = sel.id ?? sel.artId ?? sel.imageId;
  if (typeof id !== "string" || !id) refuse("BAD_FIELD", "name the item to open");
  if (IMAGE_ID_RE.test(id)) {
    if (!kinds.includes("image"))
      refuse("BAD_FIELD", "a collection image is a still: it opens as a start or end frame");
    const rec = readImage(studio.root, id);
    const abs = paths(studio.root).imageFile(rec.imageId, rec.slug);
    const rel = fwd(abs.slice(studio.repoRoot.length + 1));
    const c = containedFile(studio.repoRoot, rel);
    return {
      kind: "image",
      imageId: id,
      rel: c.rel,
      abs: c.abs,
      sha256: sha256(readFileSync(c.abs)),
    };
  }
  const repoRoot = studio?.repoRoot;
  if (!repoRoot) refuse("NOT_FOUND", "the project registry is not mounted");
  const seq = SEQ_RE.test(id);
  const rec = fromRegistry(repoRoot, seq ? id.slice(4) : id);
  const fileKind = rec.file?.kind;
  if (seq || fileKind === "set") {
    if (!kinds.includes("sequence")) refuse("BAD_FIELD", "a frame set opens in the sheet editor");
    const frames = sequenceFrames(repoRoot, rec).map((p) => containedFile(repoRoot, p));
    if (frames.length < 2) refuse("BAD_FIELD", "a frame set needs at least two frames");
    return {
      kind: "sequence",
      artId: rec.artId,
      rel: frames[0].rel,
      abs: frames[0].abs,
      frames,
      sha256: null,
    };
  }
  if (fileKind === "model") refuse("BAD_FIELD", "a 3D model has no Sprites mode"); // nothing read
  const c = containedFile(repoRoot, rec.file?.path ?? "");
  if (fileKind === "video") {
    if (!kinds.includes("clip"))
      refuse("BAD_FIELD", "a video opens as a clip (frames of a new take)");
    if (!CLIP_EXTS.includes(extOf(c.rel)))
      refuse("BAD_FIELD", `a clip must be one of ${CLIP_EXTS.join(" ")}`);
    return { kind: "clip", artId: rec.artId, ...c, sha256: sha256(readFileSync(c.abs)) };
  }
  if (fileKind !== "image" || extOf(c.rel) !== ".png")
    refuse("BAD_FIELD", "only PNG images open here");
  const kind = kinds.includes("sheet") ? "sheet" : "image";
  if (!kinds.includes(kind))
    refuse("BAD_FIELD", `this action opens ${kinds.join(" or ")}, not an image`);
  return { kind, artId: rec.artId, ...c, sha256: sha256(readFileSync(c.abs)) };
}

/**
 * "Open in Sprites" (plan 2026-11-20 §6.5): { mode: sprite | adopt | clip | sheet | start, ... }.
 * `sprite:<id>` is a record; a registered file goes through openModeOf (sprite-record-index.mjs).
 */
export function spritesOpen(studio, sel) {
  const id = String(sel.id ?? sel.artId ?? sel.imageId ?? "");
  if (IMAGE_ID_RE.test(id)) return { mode: "start" };
  if (SEQ_RE.test(id)) return { mode: "sheet" };
  if (id.startsWith("sprite:")) return openModeOf(studio.repoRoot, { sprite: id.slice(7) });
  const rec = fromRegistry(studio.repoRoot, id);
  if (rec.file?.kind === "set") return { mode: "sheet" };
  const c = containedFile(studio.repoRoot, rec.file?.path ?? "");
  return openModeOf(studio.repoRoot, { rel: c.rel, video: rec.file?.kind === "video" });
}
export const spritesModeFor = (studio, sel) => spritesOpen(studio, sel).mode;
