// What an art-gen JOB is, before anything is spent: the items (one image, a batch, or a layered
// scene), each normalized and run through the same guards jen-generate-cli applies (character
// baseline, identity-sheet route, painted text, model->backend), priced per item, and frozen as
// the stored plan (art-plan-store) with every ref and the art direction pinned by sha256. The
// plan is the generation record written BEFORE the spend; art-gen-job.mjs runs it and records the
// outputs. Repo-relative paths only: a path that leaves the repo is refused.
import { join, relative, resolve } from "node:path";
import { layerItems } from "./art-gen-layers.mjs";
import { safeRepoPath } from "./art-gen-paths.mjs";
import { freezePerception, perceptionItems } from "./art-gen-perceive.mjs";
import { declaresPrice, itemPrice, perceptionQuote, probePrice } from "./art-gen-price.mjs";
import { intentWarnings, markReuse } from "./art-gen-reuse.mjs";
import { blobPath, freezePlan } from "./art-plan-store.mjs";
import { versionRef } from "./art-version-source.mjs";
import { withBackend } from "./image-backend-choice.mjs";
import { enforceCharacterBaseline } from "./jen-character-sheet.mjs";
import {
  characterSheetNames,
  enforceCharacterRoute,
  enforcePaintedText,
} from "./jen-generate-guards.mjs";
import { ASSET_TYPES, REF_ROLES } from "./prompt-recipes.mjs";
import { parseEstimateBody } from "./sprite-studio-api-image-body.mjs";
import { DEFAULT_MODEL, modelEntry } from "./sprite-studio-backends.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { readArtDirection } from "./sprite-studio-image-plan.mjs";
import { resolveBackground } from "./transparency.mjs";

export { declaresPrice, itemPrice, LIVE_PROBE_SIZE, probePrice } from "./art-gen-price.mjs";

/** The fields that make an art_generate_image call a job (the jen-generate-cli surface). */
export const JOB_KEYS = Object.freeze([
  "out",
  "character",
  "refs",
  "outputFormat",
  "allowPaintedText",
  "noTaste",
  "artDirection",
  "probe",
  "probeLive",
  "allowUnpricedSpend",
  "batch",
  "layers",
  "perceive",
]);
const ITEM_KEYS = [
  "prompt",
  "out",
  "label",
  "size",
  "quality",
  "model",
  "backend",
  "seed",
  "character",
  "refs",
  "background",
  "assetType",
  "outputFormat",
  "allowPaintedText",
];
export const MAX_JOB_ITEMS = 9;
export const isJob = (args) => JOB_KEYS.some((k) => args?.[k] !== undefined);

const bad = (code, m) => {
  throw new StoreError(code, m);
};
const pick = (o, keys) =>
  Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

/** `p` as a forward-slash repo-relative path inside `repoRoot`, or a BAD_PATH refusal. */
export const repoRel = (repoRoot, p, what, o) => safeRepoPath(repoRoot, p, what, o);

const suffixOut = (out, i, n) =>
  !out || n === 1 ? out : out.replace(/(\.png)?$/i, () => `-${i + 1}.png`);

/**
 * One --batch entry as its images: `count` copies (jen-generate-cli's `n` is the same field and is
 * accepted as an alias; both given and different is refused), each --out suffixed -1, -2, ...
 * `workflow` (a ComfyUI workflow file) is refused: art-gen does not support it yet.
 */
function batchItem(base, it, j) {
  const tag = it.label || `batch item ${j + 1}`;
  if (it.workflow !== undefined)
    bad("BAD_FIELD", `${tag}: workflow (a ComfyUI workflow file) is not supported by art-gen yet`);
  if (it.n !== undefined && it.count !== undefined && it.n !== it.count)
    bad("BAD_FIELD", `${tag}: n and count name the same thing and differ (${it.n} vs ${it.count})`);
  const { n, count: c, workflow: _w, ...rest } = it;
  const count = c ?? n ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > MAX_JOB_ITEMS)
    bad("BAD_FIELD", `${tag}: count must be a whole number from 1 to ${MAX_JOB_ITEMS}`);
  const item = { ...base, ...rest };
  return Array.from({ length: count }, (_, i) => ({ ...item, out: suffixOut(item.out, i, count) }));
}

function expand(args) {
  const base = pick(args, ITEM_KEYS);
  if (args.batch) return args.batch.flatMap((it, j) => batchItem(base, it, j));
  if (args.layers) return layerItems(base, args.layers);
  const n = args.count ?? 1;
  return Array.from({ length: n }, (_, i) => ({ ...base, out: suffixOut(base.out, i, n) }));
}

function normalize(repoRoot, it, i, cfg) {
  const tag = it.label || `item ${i + 1}`;
  if (!String(it.prompt ?? "").trim()) bad("BAD_FIELD", `${tag}: a prompt is required`);
  const shape = parseEstimateBody(
    pick({ ...withBackend(it, cfg), count: 1 }, ["backend", "model", "size", "quality", "count"]),
  );
  if (it.outputFormat && it.outputFormat !== "png")
    bad(
      "BAD_FIELD",
      `${tag}: the studio store keeps canonical PNG, so --output-format must be png`,
    );
  if (it.assetType !== undefined && !ASSET_TYPES.includes(it.assetType))
    bad("BAD_FIELD", `${tag}: asset type must be one of ${ASSET_TYPES.join(" | ")}`);
  const refs = (it.refs ?? []).map((r) => {
    if (!REF_ROLES.includes(r?.role))
      bad("BAD_FIELD", `${tag}: ref role must be one of ${REF_ROLES.join(" | ")}`);
    if (r.pathId !== undefined || r.sha256 !== undefined) return versionRef(repoRoot, r, tag);
    return { role: r.role, path: repoRel(repoRoot, r.path, "--ref") };
  });
  const out = it.out === undefined ? undefined : repoRel(repoRoot, it.out, "--out", { out: true });
  if (out && !/\.png$/i.test(out)) bad("BAD_PATH", `${tag}: --out must name a .png file`);
  return {
    ...it,
    ...shape,
    refs,
    out,
    label: it.label ?? "",
    background: resolveBackground({ assetType: it.assetType, background: it.background }),
    seed: it.seed ?? null,
  };
}

/** jen-generate-cli's own guards, in process, so a refusal lands before any record or spend. */
function guard(repoRoot, items) {
  const abs = items.map((it) => ({
    ...it,
    refs: it.refs.map((r) => (r.version ? r : { ...r, path: join(repoRoot, r.path) })),
  }));
  let out;
  try {
    out = enforceCharacterBaseline(abs, { root: repoRoot });
    out = enforceCharacterRoute(out, characterSheetNames(repoRoot));
    out = enforcePaintedText(out);
  } catch (e) {
    bad("GUARD_REFUSED", e.message);
  }
  const back = (p) => repoRel(repoRoot, relative(resolve(repoRoot), p), "--ref");
  const backRef = (r) => (r.version ? r : { ...r, path: back(r.path) }); // a version ref: as read
  return out.map((it) => ({ ...it, refs: it.refs.map(backRef) }));
}

function checkRefs(it, derived) {
  const entry = modelEntry(it.backend, it.model);
  const n = it.refs.length + (derived ? 1 : 0);
  if (n && entry && !entry.refCapable)
    bad(
      "BAD_FIELD",
      `${it.model} on ${it.backend} takes no reference images; name a model that does, e.g. --model ${DEFAULT_MODEL}`,
    );
  if (entry?.maxRefs && n > entry.maxRefs)
    bad("BAD_FIELD", `${it.model} accepts at most ${entry.maxRefs} reference images (got ${n})`);
  if (entry?.refsRequired && !n)
    bad("BAD_FIELD", `${it.model} is an edit model and needs a reference image`);
}

/** The job's items, normalized and guarded, each with its own price. Writes nothing. */
export function prepareJob(args, { repoRoot, cfg = {}, studioRoot }) {
  if (args.perceive) return perceptionItems(args, { repoRoot, cfg, studioRoot });
  const raw = expand(args);
  if (!raw.length || raw.length > MAX_JOB_ITEMS)
    bad("BAD_FIELD", `a job holds 1-${MAX_JOB_ITEMS} images (got ${raw.length})`);
  const items = guard(
    repoRoot,
    raw.map((it, i) => normalize(repoRoot, it, i, cfg)),
  );
  const priced = items.map((it) => {
    const derived = Boolean(it.layer && it.layer.role !== "composite") || args.fromImageId != null;
    checkRefs(it, derived);
    const price = itemPrice(it, args.allowUnpricedSpend, cfg);
    return { ...it, ...price, probeUsd: args.probeLive ? probePrice(it, price.usd, cfg) : 0 };
  });
  // A changed --batch roster keeps what it already paid for (art-gen-reuse.mjs): $0, no spawn.
  return markReuse(priced, args, { workRoot: repoRoot, studioRoot, cfg });
}

/** The checkout a job's paths (--ref, --out, --art-direction) resolve in: the call's target. */
const workRootOf = (deps) => deps?.target?.root ?? deps?.studio?.repoRoot ?? ".";

/** One quote for the whole job: approval and the budget are judged per JOB, never per image. */
export function jobQuote(args, deps) {
  const studioRoot = deps?.studio?.root;
  const items = prepareJob(args, {
    repoRoot: workRootOf(deps),
    cfg: deps?.studio?.cfg ?? {},
    studioRoot,
  });
  const models = [...new Set(items.map((i) => i.model))];
  // The live probe's images are part of the job: quoted, approved and reserved with it.
  const probeUsd = Number(items.reduce((s, i) => s + i.probeUsd, 0).toFixed(6));
  const warnings = intentWarnings(args, items);
  return {
    usd: Number(items.reduce((s, i) => s + i.usd + i.probeUsd, 0).toFixed(6)),
    ...(warnings.length ? { warnings } : {}),
    ...(probeUsd ? { probeUsd } : {}),
    backend: [...new Set(items.map((i) => i.backend))].join("+"),
    model: models.length === 1 ? models[0] : models.join("+"),
    count: items.length,
    declaredPrice: declaresPrice(items),
    items: items.map((i) => ({
      label: i.label,
      backend: i.backend,
      model: i.model,
      usd: i.usd,
      layer: i.layer?.name,
      ...(i.reusedFrom ? { reusedFrom: i.reusedFrom } : {}),
      ...perceptionQuote(i),
    })),
  };
}

/**
 * The generation record, frozen before the spend: every item's prompt, model, size, quality,
 * background, seed, character, output target and price; every ref and the art direction pinned by
 * bytes (sha256 + blob) with its repo-relative path kept beside it; the job flags and the quote.
 * Paths resolve in the call's target checkout (deps.target), whose id the plan carries, so an
 * approval never carries over to a delivery into another checkout.
 */
export function resolveJobPlan(args, deps) {
  const studio = deps?.studio;
  if (!studio?.root) return null;
  const repoRoot = studio.repoRoot ?? ".";
  const work = workRootOf(deps);
  const items = prepareJob(args, {
    repoRoot: work,
    cfg: studio.cfg ?? {},
    studioRoot: studio.root,
  });
  if (args.perceive)
    return freezePerception(args, {
      studio,
      target: deps?.target,
      items,
      quote: jobQuote(args, deps),
    });
  const refs = items.flatMap((it, i) =>
    it.refs.map((r) =>
      r.version
        ? { role: r.role, rel: r.version.rel, item: i, path: r.path, from: r.version.id }
        : { role: r.role, rel: r.path, item: i, path: join(work, r.path) },
    ),
  );
  const adRel = args.artDirection ? repoRel(work, args.artDirection, "--art-direction") : null;
  const art = adRel ? { path: join(work, adRel), rel: adRel } : readArtDirection(work);
  const quote = jobQuote(args, deps);
  const plan = {
    v: 1,
    action: "art_generate_image",
    job: true,
    subject: args.subject ?? args.characterId ?? "image",
    characterId: args.characterId ?? null,
    fromImageId: args.fromImageId ?? null,
    items: items.map(({ refs: _r, ...it }) => it),
    refs,
    artDirection: art.path ? { path: art.path, ...(art.rel ? { rel: art.rel } : {}) } : null,
    flags: pick(args, ["noTaste", "probe", "probeLive"]),
    quote,
    ...(deps?.target?.git ? { checkoutId: deps.target.checkoutId } : {}),
  };
  const frozen = freezePlan(studio.root, plan, { repoRoot });
  const moved = frozen.plan.refs.find((r) => r.from && r.from.sha256 !== r.sha256);
  if (moved) bad("CHANGED", `ref ${moved.rel} changed while it was pinned: inspect it again`);
  return frozen;
}

/**
 * The FROZEN blob behind a pinned ref: what the approved plan digest covers, so the generator gets
 * exactly the bytes that were quoted and approved, whatever happened to the live file since (edited
 * or deleted). `rel` and `sha256` stay as provenance for the image record. A blob that is missing or
 * no longer matches its sha256 is refused (PLAN_TAMPERED).
 */
export function frozenRef(repoRoot, r) {
  let path;
  try {
    path = blobPath(repoRoot, r);
  } catch (e) {
    if (e?.code === "PLAN_TAMPERED") throw e;
    bad("PLAN_TAMPERED", `the stored blob for ref ${r.rel ?? r.blob} is missing`);
  }
  return { role: r.role, path, rel: r.rel, sha256: r.sha256 };
}
