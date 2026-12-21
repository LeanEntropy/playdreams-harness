// URL parsing and per-kind path resolution for Sprite Studio media — the half of the media surface
// that turns a request URL into a proven store path, split out of sprite-studio-media.mjs (the HTTP
// handler) so each stays small and the resolver can grow as new kinds arrive. Behaviour is unchanged
// by the split. The security model — four controls, fail-closed — is documented on the handler.
import { extname, join } from "node:path";
import { isLinked, sheetFiles, stateFor } from "./sprite-studio-checkout-state.mjs";
import { cleanSetDir, isCleanSet } from "./sprite-studio-clean-sets.mjs";
import { readImage } from "./sprite-studio-collection.mjs";
import {
  assertContained,
  ID_RE,
  isImageId,
  RESERVED_NAMES,
  StoreError,
} from "./sprite-studio-ids.mjs";
import { FRAME_SETS, frameLeaf, isTakeId, paths } from "./sprite-studio-paths.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { readTakeRecord } from "./sprite-studio-takes.mjs";

export const MEDIA_PREFIX = "/media/art-studio/";
export const MEDIA_TYPES = { ".png": "image/png", ".mp4": "video/mp4", ".webm": "video/webm" };

// A reference index is canonical: one URL per index, no leading zero, no unbounded digit run.
// `007.png` and `7.png` naming the same binding is a cache and audit hazard, not just untidy.
const REF_INDEX_LEAF = /^([1-9]\d{0,8})\.png$/;

/**
 * Split the path below the prefix into decoded segments, or null if any of it is not a plain
 * segment. Decoding happens PER SEGMENT, after the split, so a percent-encoded separator can
 * never manufacture (or erase) a segment boundary — the classic way a single whole-path
 * `decodeURIComponent` gets defeated. This is the half of parsing that plan 2's `/frame/…` and
 * `/clip/…` routes reuse unchanged; only the per-kind shape below it changes.
 *
 * Exported ONLY so the suite can pin the separator and control-character checks. With today's
 * strict id shape those two are unreachable through `parseMediaUrl` — `ID_RE` and the segment
 * count reject the same inputs first — so a test driving only the public route could not tell
 * them from their absence. They are what keeps the guarantee true for plan 2's laxer segments.
 */
export function mediaSegments(url) {
  if (typeof url !== "string" || url === "") return null;
  const path = url.split("?")[0].split("#")[0];
  if (!path.startsWith(MEDIA_PREFIX)) return null;
  const out = [];
  for (const segment of path.slice(MEDIA_PREFIX.length).split("/")) {
    let decoded;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return null; // a malformed or overlong escape is an attack, not a typo
    }
    // A decoded segment that reintroduces a separator, a traversal step, a NUL or any control
    // character was smuggled through the encoding. The id allowlist below would reject these
    // anyway; refusing them here keeps that true for every future segment shape as well.
    if (decoded === "" || decoded === "." || decoded === "..") return null;
    if (decoded.includes("/") || decoded.includes("\\")) return null;
    for (const ch of decoded) {
      const cp = ch.codePointAt(0);
      if (cp < 0x20 || cp === 0x7f) return null;
    }
    out.push(decoded);
  }
  return out;
}

const isCharacterId = (s) => ID_RE.test(s) && !RESERVED_NAMES.has(s);

// One frame of one take: `<characterId>/frame/<actionId>/<takeId>/<raw|clean>/<n>.png`. Every
// segment is an id, a canonical take id, a fixed set name or a canonical integer — never a path.
const FRAME_LEAF = /^([1-9]\d{0,5})\.png$/;

// A checkout's own clean set adds one segment, its recipe hash (sprite-studio-clean-sets.mjs):
// `<characterId>/frame/<actionId>/<takeId>/clean/<recipeHash>/<n>.png`.
function parseFrameRef([characterId, kind, actionId, takeId, set, ...rest]) {
  if (kind !== "frame" || !isCharacterId(characterId) || !ID_RE.test(actionId)) return null;
  if (!isTakeId(takeId) || !FRAME_SETS.includes(set)) return null;
  const cleanSet = rest.length === 2 ? rest[0] : undefined;
  if (cleanSet !== undefined && (set !== "clean" || !isCleanSet(cleanSet))) return null;
  const m = FRAME_LEAF.exec(rest[rest.length - 1]);
  if (!m) return null;
  const ref = { kind: "frame", characterId, actionId, takeId, set, index: Number(m[1]) };
  return cleanSet ? { ...ref, cleanSet } : ref;
}

// A linked checkout's sheet: `<characterId>/sheet/<checkoutId>/<actionId>.png` (§9.6).
const SHEET_LEAF = /^([a-z][a-z0-9-]{0,62})\.png$/;
function parseSheetRef([characterId, kind, checkoutId, leaf]) {
  const m = kind === "sheet" ? SHEET_LEAF.exec(leaf) : null;
  if (!m || !isCharacterId(characterId) || typeof checkoutId !== "string") return null;
  try {
    if (!isLinked(checkoutId)) return null;
  } catch {
    return null;
  }
  return { kind: "sheet", characterId, actionId: m[1], checkoutId };
}

// One take's kept source clip: `<characterId>/clip/<actionId>/<takeId>.<mp4|webm>`. The leaf is the
// canonical take id plus a servable video ext — never a filesystem name (`clip.mp4` on disk is NOT
// addressable; only the take id is). The ext on the wire is matched to the stored clip's ext in the
// resolver, so one clip has exactly one url.
const CLIP_LEAF = /^(t-\d{3,6})\.(mp4|webm)$/;

function parseClipRef([characterId, kind, actionId, leaf]) {
  if (kind !== "clip" || !isCharacterId(characterId) || !ID_RE.test(actionId)) return null;
  const m = CLIP_LEAF.exec(leaf);
  if (!m || !isTakeId(m[1])) return null;
  return { kind: "clip", characterId, actionId, takeId: m[1], ext: m[2] };
}

// One collection image by its canonical id: `image/<imageId>.png` (the Images page). The leaf is
// the id plus `.png` — never the stored slug or file name.
const IMAGE_LEAF = /^(i-\d{3,6})\.png$/;

function parseImageRef([kind, leaf]) {
  const m = kind === "image" ? IMAGE_LEAF.exec(leaf) : null;
  return m && isImageId(m[1]) ? { kind: "image", imageId: m[1] } : null;
}

/**
 * `/media/art-studio/<characterId>/reference/<index>.png` (1-based into the subject's bound
 * references), the `/frame/…` route and the `/clip/…` route parse here; nothing else does.
 * Containment, the allowlist and the token gate apply unchanged.
 */
export function parseMediaUrl(url) {
  const segments = mediaSegments(url);
  if (segments?.length === 2) return parseImageRef(segments);
  if (segments?.length === 6 || segments?.length === 7) return parseFrameRef(segments);
  if (segments?.length === 4) return parseClipRef(segments) ?? parseSheetRef(segments);
  if (segments?.length !== 3) return null;
  const [characterId, kind, leaf] = segments;
  if (kind === "sheet") {
    const m = /^([a-z][a-z0-9-]{0,62})\.png$/.exec(leaf);
    return m && isCharacterId(characterId) ? { kind: "sheet", characterId, actionId: m[1] } : null;
  }
  if (kind !== "reference" || !isCharacterId(characterId)) return null;
  const m = REF_INDEX_LEAF.exec(leaf);
  if (!m) return null;
  return { characterId, kind: "reference", index: Number(m[1]) };
}

export const frameUrl = ({ characterId, actionId, takeId, set, index, cleanSet }) =>
  `${MEDIA_PREFIX}${characterId}/frame/${actionId}/${takeId}/${set}/${cleanSet ? `${cleanSet}/` : ""}${index}.png`;

export const sheetUrl = ({ characterId, actionId, checkoutId }) =>
  `${MEDIA_PREFIX}${characterId}/sheet/${checkoutId ? `${checkoutId}/` : ""}${actionId}.png`;

export const clipUrl = ({ characterId, actionId, takeId, ext }) =>
  `${MEDIA_PREFIX}${characterId}/clip/${actionId}/${takeId}.${ext}`;

/**
 * Per-kind lookup: prove the thing is indexed, then hand back the path the store owns for it.
 * A kind builds a path ONLY through `paths()`; it never joins a caller's string onto the root.
 * Plan 2 adds entries here and inherits the containment and allowlist checks in `resolveMedia`.
 */
const MEDIA_KINDS = {
  image(root, ref) {
    // readImage refuses a non-canonical id and an unknown one (NOT_FOUND); the path comes from
    // the collection's own helper, which re-asserts both halves of the stored leaf.
    const image = readImage(root, ref.imageId);
    return paths(root).imageFile(image.imageId, image.slug);
  },
  reference(root, ref) {
    // A reference is a BINDING to a collection image; `ref.index` is 1-based into the subject's
    // bound list. Resolve to the CURRENT bytes of that image through the collection's own path
    // helper — a binding to a since-removed image reads as NOT_FOUND, exactly as `readImage` does,
    // never as a path built from a caller-supplied rev.
    const binding = readCharacter(root, ref.characterId).identity.references[ref.index - 1];
    if (!binding)
      throw new StoreError("NOT_FOUND", `no reference ${ref.index} for "${ref.characterId}"`);
    const image = readImage(root, binding.imageId);
    return paths(root).imageFile(image.imageId, image.slug);
  },
  frame(root, ref) {
    const action = readCharacter(root, ref.characterId).actions.find((a) => a.id === ref.actionId);
    if (!action?.takes.includes(ref.takeId)) throw new StoreError("NOT_FOUND", "no such take");
    const ids = [ref.characterId, ref.actionId, ref.takeId];
    const dir = ref.cleanSet
      ? cleanSetDir(root, ...ids, ref.cleanSet)
      : paths(root).frameSetDir(...ids, ref.set);
    return join(dir, frameLeaf(ref.index));
  },
  sheet(root, ref) {
    // A linked checkout's sheet is its own state's sheet, in its own files (§9.6).
    const doc = readCharacter(root, ref.characterId);
    if (!doc.actions.some((a) => a.id === ref.actionId))
      throw new StoreError("NOT_FOUND", "no sheet for that action");
    if (!stateFor(doc, ref.actionId, ref.checkoutId, root).artifacts?.sheet)
      throw new StoreError("NOT_FOUND", "no sheet for that action");
    return sheetFiles(root, ref.characterId, ref.actionId, ref.checkoutId).image;
  },
  clip(root, ref) {
    const action = readCharacter(root, ref.characterId).actions.find((a) => a.id === ref.actionId);
    if (!action?.takes.includes(ref.takeId)) throw new StoreError("NOT_FOUND", "no such take");
    const file = readTakeRecord(root, ref.characterId, ref.actionId, ref.takeId)?.clip?.file;
    if (!file) throw new StoreError("NOT_FOUND", "take has no clip");
    // Canonical: the ext on the wire must be the stored clip's ext. A clip kept as .mov/.mkv has no
    // servable url and is refused here (the allowlist would refuse it too); an mp4/webm clip resolves
    // to a path the allowlist then accepts.
    if (extname(file).toLowerCase() !== `.${ref.ext}`)
      throw new StoreError("NOT_FOUND", "clip ext mismatch");
    return join(paths(root).takeDir(ref.characterId, ref.actionId, ref.takeId), file);
  },
};

/**
 * The extension allowlist, on a RESOLVED path. Exported so the suite can pin the control
 * itself: every path the current kinds produce ends in `.png`, so a test driving only the
 * public route could not tell an allowlist from its absence, and a "simplify this" pass could
 * delete it with the suite still green.
 *
 * `extname` takes the LAST dot, so `x.png.env` is `.env` and refused, `x.png.` is `.` and
 * refused, and an extensionless name is `""` and refused. Case is folded because a
 * case-insensitive filesystem will happily serve `R-001.PNG`.
 */
export function mediaTypeFor(path) {
  return MEDIA_TYPES[extname(String(path)).toLowerCase()] ?? null;
}

/**
 * `kinds` is injectable in the house `deps` idiom (`assertContained(root, target, deps = {})`,
 * `assertStoreIgnored(root, deps = {})`, `initStore(root, { exec })`). It exists so the two checks
 * below can be pinned behaviourally: both guard kinds that do not exist yet, so with only the
 * built-in `reference` kind — whose path already goes through `paths()` and always ends `.png` —
 * neither is reachable, and a "this is dead, simplify it" pass would delete both with the suite
 * green. Injecting a kind makes the guarantee this module claims for EVERY kind a tested one.
 */
export function resolveMedia(root, ref, { kinds = MEDIA_KINDS } = {}) {
  const lookup = kinds[ref?.kind];
  // Refuse an unknown kind before touching the filesystem, and refuse it as NOT_FOUND: what
  // media kinds exist is not something an unauthorised prober should learn from a status.
  if (typeof lookup !== "function") throw new StoreError("NOT_FOUND", "unknown media kind");
  // Containment is re-asserted HERE and not merely inherited from `paths()`, so this module
  // guarantees it for every kind regardless of how a future path is built. `assertContained`
  // realpaths the target (or its nearest existing ancestor) before comparing, so a symlink
  // pointing out of the store is caught after resolution, not just before it.
  const path = assertContained(root, lookup(root, ref));
  const contentType = mediaTypeFor(path);
  if (!contentType) throw new StoreError("NOT_FOUND", "not a servable media type");
  return { path, contentType };
}
