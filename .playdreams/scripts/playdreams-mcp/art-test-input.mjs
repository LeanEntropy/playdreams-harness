// The inputs the art_test_* tools share: one image named by art id or repo-relative path (resolved
// through the gallery's resolveSafe: inside the project, a media file, no link on the way), or one
// take named by character / action / take id. In-process only: decode, never spawn.
import { readFileSync, realpathSync } from "node:fs";
import { relative } from "node:path";
import { resolveSafe } from "../art-gallery-api.mjs";
import { loadIndex } from "../art-registry.mjs";
import { resolveWriteTarget, WriteTargetError } from "../art-write-root.mjs";
import { decodePng } from "../png-codec.mjs";
import { checkoutOf } from "../sprite-studio-checkout-state.mjs";

export const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const ID = { type: "string", pattern: "^[a-z][a-z0-9-]{0,62}$" };

export const IMAGE_PROPS = {
  artId: { type: "string", pattern: "^[A-Za-z0-9-]{1,100}$", description: "an art record id" },
  path: { type: "string", maxLength: 400, description: "a repo-relative PNG path (or artId)" },
};
export const TAKE_PROPS = {
  characterId: ID,
  actionId: ID,
  takeId: { type: "string", pattern: "^t-[0-9]{3,6}$", description: "e.g. t-001" },
};

// A take read may name a checkout (plan 2026-11-18 §9.6): the take is then read as that checkout's
// selection sees it (its own clean set) and the result carries its If-Match `rev`, so a write that
// follows needs no REVISION_CONFLICT round trip. Without workdir the read answers as before.
export const TAKE_READ_PROPS = {
  ...TAKE_PROPS,
  workdir: {
    type: "string",
    maxLength: 1024,
    description:
      "optional: the absolute path of your checkout; a take is read as that checkout sees it and rev is its If-Match revision",
  },
};

/**
 * The take ids a read uses (`checkoutId` added when workdir names a checkout) and what the result
 * adds: `withRev(rev)` is { rev } only when workdir was given. An unknown workdir is refused.
 */
export function takeRead(deps, ids, workdir) {
  if (workdir === undefined) return { read: ids, withRev: () => ({}) };
  const home = deps?.studio?.repoRoot;
  if (typeof home !== "string" || !home) throw fail(503, "NO_STUDIO", "the studio is not mounted");
  deps.checkoutCache ??= new Map();
  let target;
  try {
    const opts = { cache: deps.checkoutCache, ...(deps.writeRootOpts ?? {}) };
    target = resolveWriteTarget(home, { workdir }, opts);
  } catch (e) {
    if (e instanceof WriteTargetError) throw fail(e.status, e.code, e.message);
    throw e;
  }
  const checkoutId = checkoutOf(storeOf(deps), target) ?? undefined;
  return { read: { ...ids, checkoutId }, withRev: (rev) => ({ rev }) };
}

export const repoOf = (deps) => {
  const r = deps?.studio?.repoRoot;
  if (typeof r !== "string" || !r) throw fail(503, "NO_STUDIO", "the studio store is not mounted");
  return r;
};
export const storeOf = (deps) => {
  const r = deps?.studio?.root;
  if (typeof r !== "string" || !r) throw fail(503, "NO_STUDIO", "the studio store is not mounted");
  return r;
};

/** The take ids when all three are given, null when none are; a partial set is refused. */
export function takeIds(args) {
  const { characterId, actionId, takeId } = args;
  const n = [characterId, actionId, takeId].filter((v) => v !== undefined).length;
  if (n === 0) return null;
  if (n !== 3) throw fail(400, "BAD_ARGS", "a take needs characterId, actionId and takeId");
  return { characterId, actionId, takeId };
}

/** One PNG by artId or path → { abs, rel, img }. Throws NOT_FOUND / BAD_PATH / BAD_PNG. */
export function loadImage(repoRoot, { artId, path }) {
  if ((artId === undefined) === (path === undefined))
    throw fail(400, "BAD_ARGS", "name exactly one image: artId or path");
  let rel = path;
  if (artId !== undefined) {
    rel = loadIndex(repoRoot).records.get(artId)?.file?.path;
    if (typeof rel !== "string") throw fail(404, "NOT_FOUND", "no such art");
  }
  if (!/\.png$/i.test(rel)) throw fail(400, "BAD_PATH", "the art_test tools read PNG files");
  const at = resolveSafe(repoRoot, rel);
  if (at.err === "MISSING") throw fail(404, "NOT_FOUND", "no such file");
  if (at.err) throw fail(400, "BAD_PATH", "path must name a PNG inside the project");
  try {
    const img = decodePng(readFileSync(at.abs));
    return {
      abs: at.abs,
      rel: relative(realpathSync(repoRoot), at.abs).replaceAll("\\", "/"),
      img,
    };
  } catch {
    throw fail(400, "BAD_PNG", "the file does not decode as a PNG");
  }
}
