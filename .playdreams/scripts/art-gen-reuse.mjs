// Batch REUSE (and the batch intent warning, at the end): a --batch roster that changed keeps the items it already paid for. Each batch item
// gets a reuse key, a sha256 over what is actually SENT: the composed prompt (recipe clauses, style
// descriptor and taste clause included, via jen-generate's own shapePrompt), the recipe table, the
// resolved request (model, backend, size, quality, background, seed, asset type, character,
// painted-text and taste flags), the bytes of every input (each ref, the --from-image source, the
// art direction) and the item's COPY ORDINAL among identical requests in the job (so count:3, or
// three identical entries, are three keys and reuse three distinct images). A stored image whose
// record carries the same key is reused, and no stored image is ever handed to two items of one job:
// the item is quoted at $0, nothing is reserved or spawned for it, and its result names the stored
// image. Everything else is a NEW item, quoted, approved and reserved under the unchanged spend
// path (art-gen-consent.mjs, sprite-studio-budget.mjs): this module can only ever lower a quote.
//
// Scope, stated plainly: batch items only (a single prompt re-run is usually a request for a new
// take, not a resume), and an item with `reuse: false` always generates afresh.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { flatKeyColorFor } from "./jen-config.mjs";
import { shapePrompt, tasteClause } from "./jen-generate.mjs";
import { promptFamily, RECIPES } from "./prompt-recipes.mjs";
import { listImages, readImage } from "./sprite-studio-collection.mjs";
import { readArtDirection } from "./sprite-studio-image-plan.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { fingerprintArtDirection, lastApproved } from "./taste-memory.mjs";
import { alphaStrategyFor } from "./transparency.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fileSha = (path) => {
  try {
    return sha(readFileSync(path));
  } catch {
    return null; // an unreadable input never matches anything: no reuse
  }
};

const REQUEST_KEYS = [
  "prompt",
  "backend",
  "model",
  "size",
  "quality",
  "background",
  "seed",
  "assetType",
  "character",
  "allowPaintedText",
];

const KEY_VERSION = 2; // v2: composed prompt, recipe table, --from-image source, copy ordinal
const RECIPE_SHA = sha(JSON.stringify(RECIPES));

/** The art direction file in force for a job, or null. */
function artDirectionPath(workRoot, artDirection) {
  return artDirection ? join(workRoot, artDirection) : readArtDirection(workRoot).path;
}

/** The art direction's bytes in force for a job, or null. */
export function artDirectionSha(workRoot, artDirection) {
  const path = artDirectionPath(workRoot, artDirection);
  return path ? fileSha(path) : null;
}

const parseJson = (path) => {
  try {
    return path ? JSON.parse(readFileSync(path, "utf8")) : null;
  } catch {
    return null;
  }
};

/**
 * The prompt the generator will be sent for this item: jen-generate's shapePrompt over the same
 * inputs generate() resolves (family, art direction, asset type, alpha strategy, flat-key colour,
 * taste clause). Throws only on an unknown asset type, which normalize() already refused.
 */
export function composedPrompt(it, ctx) {
  const family = promptFamily({ backend: it.backend, model: it.model });
  const req = {
    backend: it.backend,
    model: it.model,
    assetType: it.assetType,
    background: it.background,
  };
  const tasteKey = ctx.flags?.noTaste ? "" : it.label;
  const tasteBias =
    tasteKey && ctx.readTaste
      ? tasteClause(ctx.readTaste(tasteKey), {
          fingerprint: fingerprintArtDirection(ctx.artDirection ?? null),
        })
      : "";
  return shapePrompt(it.prompt, {
    family,
    artDirection: ctx.artDirection ?? {},
    assetType: it.assetType,
    alphaStrategy: alphaStrategyFor(req),
    flatKeyColor: flatKeyColorFor(family, ctx.cfg ?? {}),
    tasteBias,
    model: it.model,
  });
}

/** The --from-image source's bytes (the stored image file), or null when it cannot be read. */
function sourceSha(studioRoot, fromImageId) {
  try {
    const src = readImage(studioRoot, fromImageId);
    return fileSha(paths(studioRoot).imageFile(src.imageId, src.slug));
  } catch {
    return null;
  }
}

/**
 * The request digest of one normalized, guarded item (no copy ordinal); null when an input cannot
 * be hashed (never reused). ctx = { workRoot, studioRoot, artSha, artDirection, cfg, flags,
 * fromImageId, readTaste }.
 */
export function requestKey(it, ctx) {
  const refs = [];
  for (const r of it.refs ?? []) {
    const h = r.version?.sha256 ?? r.sha256 ?? fileSha(join(ctx.workRoot, r.path));
    if (!h) return null;
    refs.push({ role: r.role, sha256: h });
  }
  let from = null;
  if (ctx.fromImageId != null) {
    const h = sourceSha(ctx.studioRoot, ctx.fromImageId);
    if (!h) return null;
    from = { imageId: ctx.fromImageId, sha256: h };
  }
  let sent;
  try {
    sent = composedPrompt(it, ctx);
  } catch {
    return null;
  }
  const request = Object.fromEntries(REQUEST_KEYS.map((k) => [k, it[k] ?? null]));
  const body = {
    v: KEY_VERSION,
    request,
    sent,
    recipes: RECIPE_SHA,
    refs,
    from,
    artSha: ctx.artSha ?? null,
    noTaste: !!ctx.flags?.noTaste,
  };
  return sha(JSON.stringify(body));
}

/** The reuse key: the request digest plus the item's copy ordinal among identical requests. */
export function reuseKey(it, ctx, ordinal = 0) {
  const req = requestKey(it, ctx);
  return req ? sha(JSON.stringify({ req, copy: ordinal })) : null;
}

/** The newest stored image generated under `key` and not in `taken`, or null. */
export function findReusable(studioRoot, key, taken = new Set()) {
  if (!studioRoot || !key) return null;
  let images = [];
  try {
    images = listImages(studioRoot).images;
  } catch {
    return null;
  }
  const hit = images.filter(
    (img) => img?.generation?.reuseKey === key && img.alpha?.verdict && !taken.has(img.imageId),
  );
  return hit.length ? hit[hit.length - 1].imageId : null;
}

const tasteReader = () => (key) => {
  try {
    return lastApproved(key, 1);
  } catch {
    return [];
  }
};

/**
 * Batch items with their reuse key, and `reusedFrom` + a $0 price where a stored image matches.
 * Identical requests in one job get ordinals 0, 1, 2 ... in roster order, and an image already
 * handed to one item is never handed to another, so a count-3 entry reuses three distinct images
 * or regenerates the copies that have no distinct prior.
 */
export function markReuse(items, args, { workRoot, studioRoot, cfg, readTaste = tasteReader() }) {
  if (!args.batch) return items;
  const adPath = artDirectionPath(workRoot, args.artDirection);
  const ctx = {
    workRoot,
    studioRoot,
    artSha: adPath ? fileSha(adPath) : null,
    artDirection: parseJson(adPath),
    cfg,
    flags: args,
    fromImageId: args.fromImageId ?? null,
    readTaste,
  };
  const seen = new Map(); // request digest -> copies so far
  const taken = new Set();
  return items.map((it) => {
    if (it.reuse === false) return it;
    const req = requestKey(it, ctx);
    if (!req) return it;
    const ordinal = seen.get(req) ?? 0;
    seen.set(req, ordinal + 1);
    const key = sha(JSON.stringify({ req, copy: ordinal }));
    const from = findReusable(studioRoot, key, taken);
    if (!from) return { ...it, reuseKey: key };
    taken.add(from);
    return { ...it, reuseKey: key, reusedFrom: from, usd: 0, probeUsd: 0 };
  });
}

/** A paid --batch entry with no `intent` gets a warning, never a refusal (the job still runs). */
export function intentWarnings(args, items) {
  if (!args.batch) return [];
  const bare = items.filter((i) => i.usd > 0 && !String(i.intent ?? "").trim());
  if (!bare.length) return [];
  const names = bare.map((i) => i.label || i.prompt.slice(0, 24)).join(", ");
  return [
    `no intent on ${bare.length} paid batch item(s) (${names}): say what each must read as in play`,
  ];
}
