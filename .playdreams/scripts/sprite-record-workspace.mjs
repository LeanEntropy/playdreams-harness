// The sprite workspace's server side (plan 2026-11-20 §6.5, S6): open a sprite record (and load it
// into the per-machine store so the editor can edit it), save the store back into the record in the
// tab's edit target, adopt a sheet into a new record, and serve the bundle's frames and current
// sheet. The page sends ids only: a record path must be exactly art/sprites/<id>/<id>.sprite.json,
// a picked file resolves through the registry (sprite-studio-open.mjs), and every served file is a
// path the record itself names, contained in its checkout.
import nodeFs from "node:fs";
import { basename, extname, join, relative, resolve } from "node:path";
import { refCapBytes } from "./art-refs.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";
import { adoptHints, adoptSheet } from "./sprite-record-adopt.mjs";
import { clipSource } from "./sprite-record-clip-link.mjs";
import { openModeOf, spriteFor } from "./sprite-record-index.mjs";
import { bundlePaths, listSprites, readSprite, saveSprite } from "./sprite-record-io.mjs";
import { spriteToStore, storeToSprite } from "./sprite-record-store.mjs";
import { checkoutOf, viewFor } from "./sprite-studio-checkout-state.mjs";
import { assertId, StoreError } from "./sprite-studio-ids.mjs";
import { resolvePick } from "./sprite-studio-open.mjs";
import { canonicalJson } from "./sprite-studio-recipes.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { takeFrames } from "./sprite-studio-takes.mjs";

const JSON_RE = /^art\/sprites\/([a-z][a-z0-9-]{0,62})\/\1\.sprite\.json$/;
const FRAME_RE = /^f-[0-9a-f]{16}$/;
const fail = (code, message, status) => {
  const e = new StoreError(code, message);
  if (status) e.status = status;
  throw e;
};
const nowMs = (ctx) => {
  const t = Date.parse(ctx.now?.() ?? "");
  return Number.isFinite(t) ? t : Date.now();
};
const neutral = (d) => canonicalJson({ ...d, rev: 0, lineage: { ...d.lineage, updatedAt: null } });
const fileUrl = (jsonRel, q, checkout) =>
  `/api/art-studio/sprite/file?path=${encodeURIComponent(jsonRel)}&${q}${checkout ? `&checkout=${encodeURIComponent(checkout)}` : ""}`;

/** The record a request names: { root, jsonRel, role, state, changed }. */
export function locateSprite(ctx, { path, id } = {}, target = null) {
  const root = target?.root ?? ctx.repoRoot;
  if (!root) fail("NOT_FOUND", "the project is not mounted");
  if (path !== undefined && path !== null && path !== "") {
    if (!JSON_RE.test(String(path)))
      fail("BAD_FIELD", "path must be art/sprites/<id>/<id>.sprite.json");
    return { root, jsonRel: String(path), role: "record", state: null, changed: false };
  }
  const sid = String(id ?? "");
  if (sid.startsWith("sprite:"))
    return {
      root,
      jsonRel: bundlePaths(root, sid.slice(7)).json,
      role: "record",
      state: null,
      changed: false,
    };
  const pick = resolvePick(ctx, { id: sid }, "all");
  const mode = openModeOf(root, { rel: pick.rel, video: pick.kind === "clip" });
  if (mode.mode !== "sprite")
    fail("NOT_A_SPRITE", `${sid} opens as ${mode.mode}, not a sprite`, 409);
  return { root, ...mode };
}

function hasCharacter(storeRoot, id) {
  try {
    readCharacter(storeRoot, id);
    return true;
  } catch (e) {
    if (e.code === "NOT_FOUND") return false;
    throw e;
  }
}

function storeDiffers(storeRoot, doc, checkoutId) {
  try {
    return (
      neutral(storeToSprite(storeRoot, doc.id, { checkoutId, prior: doc }).doc) !== neutral(doc)
    );
  } catch {
    return true;
  }
}

/** Per state: the store action and take holding it, its If-Match rev and its clip's media url. */
function statesMedia(storeRoot, doc, checkoutId) {
  let view = null;
  try {
    view = viewFor(storeRoot, readCharacter(storeRoot, doc.id), checkoutId);
  } catch {}
  return doc.states.map((s) => {
    const a =
      view?.actions.find((x) => x.spriteState?.name === s.name) ??
      view?.actions.find((x) => x.id === s.name);
    if (!a?.selectedTake)
      return { name: s.name, actionId: a?.id ?? null, takeId: null, rev: null, clipUrl: null };
    try {
      const t = takeFrames(storeRoot, {
        characterId: doc.id,
        actionId: a.id,
        takeId: a.selectedTake,
        checkoutId,
      });
      return { name: s.name, actionId: a.id, takeId: t.takeId, rev: t.rev, clipUrl: t.clipUrl };
    } catch {
      return { name: s.name, actionId: a.id, takeId: a.selectedTake, rev: null, clipUrl: null };
    }
  });
}

/** The sheet as it is now: the newest export's PNG, else the sheet it was adopted from. */
function sheetOf(doc) {
  const exports = [...doc.exports].sort((a, b) =>
    String(b.at ?? "").localeCompare(String(a.at ?? "")),
  );
  for (const x of exports) {
    const png = (x.files ?? []).find((f) => /\.png$/i.test(String(f?.path ?? "")));
    if (png) return String(png.path);
  }
  const adopted = doc.adoptedFrom.at(-1);
  return adopted ? String(adopted.path) : null;
}

/**
 * openSprite(ctx, { path | id }, { target, reload }) → { doc, missing, characterId, jsonRel, role,
 * state, changed, storeDiffers, missingSources, media }. The record is loaded into the store when
 * the store has no such character (or `reload`); otherwise the store's own edits are kept and
 * `storeDiffers` says whether they differ from the record.
 */
export function openSprite(ctx, sel, { target = null, reload = false } = {}) {
  const loc = locateSprite(ctx, sel, target);
  const { doc, missing } = readSprite(loc.root, loc.jsonRel);
  const checkoutId = checkoutOf(ctx.root, target);
  let missingSources = [];
  let differs = false;
  if (missing.length === 0 && (reload || !hasCharacter(ctx.root, doc.id)))
    ({ missingSources } = spriteToStore(ctx.root, doc, loc.root, { checkoutId, now: ctx.now }));
  else differs = missing.length > 0 || storeDiffers(ctx.root, doc, checkoutId);
  const checkout = target?.checkoutId && target.checkoutId !== "w-main" ? target.checkoutId : null;
  const frames = Object.fromEntries(
    Object.keys(doc.frames).map((k) => [k, fileUrl(loc.jsonRel, `frame=${k}`, checkout)]),
  );
  return {
    doc,
    missing,
    characterId: doc.id,
    jsonRel: loc.jsonRel,
    role: loc.role,
    state: loc.state ?? doc.states[0]?.name ?? null,
    changed: Boolean(loc.changed),
    storeDiffers: differs,
    missingSources,
    media: {
      frames,
      sheet: sheetOf(doc) ? fileUrl(loc.jsonRel, "sheet=1", checkout) : null,
      states: statesMedia(ctx.root, doc, checkoutId),
    },
  };
}

/** A file the record names, as bytes: a pool frame (hash-checked) or the current sheet PNG. */
export function spriteFile(ctx, { path, frame, sheet }, target = null) {
  const loc = locateSprite(ctx, { path }, target);
  const { doc } = readSprite(loc.root, loc.jsonRel);
  let rel;
  if (frame !== undefined && frame !== null) {
    if (!FRAME_RE.test(String(frame)) || !doc.frames[frame])
      fail("NOT_FOUND", "no such frame in the record");
    rel = `${loc.jsonRel.slice(0, loc.jsonRel.lastIndexOf("/"))}/${doc.frames[frame].file}`;
  } else if (sheet) rel = sheetOf(doc) ?? fail("NOT_FOUND", "the sprite has no sheet yet");
  else fail("BAD_FIELD", "name a frame or the sheet");
  const abs = resolve(loc.root, rel);
  if (escapesDir(relative(resolve(loc.root), abs)))
    fail("PATH_ESCAPE", "the file leaves the project");
  try {
    return nodeFs.readFileSync(abs);
  } catch {
    return fail("NOT_FOUND", "the file is not on this machine");
  }
}

function priorIn(root, jsonRel) {
  try {
    return readSprite(root, jsonRel).doc;
  } catch (e) {
    if (e.code === "NOT_FOUND") return null;
    throw e;
  }
}

/** POST sprite/save: the store's character written into its record in `target` (If-Match rev). */
export function saveFromStore(ctx, { characterId, ifMatchRev }, target) {
  const id = assertId(characterId, "characterId");
  const prior = priorIn(target.root, bundlePaths(target.root, id).json);
  const { doc, frames, sources } = storeToSprite(ctx.root, id, {
    checkoutId: checkoutOf(ctx.root, target),
    prior,
  });
  return saveSprite(target, doc, frames, sources, {
    ifMatchRev,
    now: nowMs(ctx),
    capBytes: refCapBytes(target.root),
  });
}

const slugOf = (rel) =>
  basename(rel, extname(rel))
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .replace(/-?sheet$/, "")
    .slice(0, 56)
    .replace(/-+$/, "") || "sprite";

/**
 * POST sprite/adopt: the picked sheet (registry id) adopted into a record in `target`; a sheet a
 * record already adopted re-adopts into that record. The sheet itself is never written.
 */
export function adoptFromPick(ctx, body, target) {
  const pick = resolvePick(ctx, { id: body.id }, "sheet");
  if (pick.kind !== "sheet") fail("BAD_FIELD", "only a PNG sheet can be adopted");
  const known = spriteFor(target.root, { rel: pick.rel });
  const prior = known ? priorIn(target.root, known.jsonRel) : null;
  const id = prior?.id ?? assertId(body.spriteId ?? slugOf(pick.rel), "spriteId");
  if (!nodeFs.existsSync(join(target.root, pick.rel)))
    fail("NOT_FOUND", `${pick.rel} is not in the edit target`);
  const hints =
    body.hints ??
    adoptHints(target.root, pick.rel) ??
    fail("NEEDS_GRID", "give the grid: no recorded source has it");
  const sourceClip = body.sourceClip ? clipSource(ctx, body.sourceClip) : null;
  const { doc, frames } = adoptSheet(target.root, pick.rel, hints, {
    id,
    displayName: body.displayName ?? prior?.displayName,
    kind: body.kind ?? prior?.kind,
    sourceClip,
    prior,
  });
  const r = saveSprite(target, doc, frames, new Map(), {
    ifMatchRev: prior?.rev ?? 0,
    now: nowMs(ctx),
    capBytes: refCapBytes(target.root),
  });
  return { path: r.path, rev: r.rev, changed: r.changed };
}

/** GET sprite/list: the records of the checkout, for the Sprites list. */
export const listRecords = (ctx, target = null) => listSprites(target?.root ?? ctx.repoRoot ?? ".");
