// A Nano Banana 3 perception JOB, before anything is spent: one source (a studio image or a repo PNG)
// and 1-4 extraction items (mask by text or by box/point, surface normals, depth), each validated
// against every limit, given its verbatim template and frozen transform, priced at the perception
// estimate (with the derived worst case beside it), and frozen as the stored plan with the source
// pinned by its bytes. A refusal here spends nothing and reserves nothing.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DEFAULTS, LABEL_RE, LIMITS, PERCEIVE_MODES } from "./art-gen-args-perceive.mjs";
import { siblingOut } from "./art-gen-layers.mjs";
import { safeRepoPath } from "./art-gen-paths.mjs";
import { freezePlan } from "./art-plan-store.mjs";
import {
  GOOGLE_PER_IMAGE_USD,
  perceptionEstimateUsd,
  worstCaseUsd,
} from "./lib/google-image-pricing.mjs";
import { DECODER_VERSION } from "./perception-decode.mjs";
import {
  boxToPrompt,
  freezeTransform,
  pointToPrompt,
  TRANSFORM_VERSION,
} from "./perception-geometry.mjs";
import {
  colorJsonPrompt,
  DEPTH_STEERING,
  depthPrompt,
  NORMALS_STEERING,
  normalsPrompt,
  PROMPT_VERSION,
  referringPrompt,
} from "./perception-prompts.mjs";
import { readPngHeader } from "./png-codec.mjs";
import { readImage } from "./sprite-studio-collection.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { paths } from "./sprite-studio-paths.mjs";

export const PERCEPTION_MODEL = "gemini-nano-banana-3";
export {
  DEFAULTS,
  LABEL_RE,
  LIMITS,
  PERCEIVE_MODES,
  PERCEIVE_SHAPE,
} from "./art-gen-args-perceive.mjs";

const STEERING = { mask: {}, normals: NORMALS_STEERING, depth: DEPTH_STEERING };

const bad = (code, m) => {
  throw new StoreError(code, m);
};

/** The source: { rel, path (absolute), imageId?, bytes, header }, every limit checked first. */
export function perceptionSource(args, { repoRoot, studioRoot }) {
  const list = [args.perceive].flat();
  const rels = [...new Set(list.map((p) => p.source).filter(Boolean))];
  if (rels.length > 1) bad("BAD_FIELD", "every perceive item reads the one source");
  if (rels.length && args.fromImageId != null)
    bad("BAD_FIELD", "give source or fromImageId, not both");
  let src;
  if (args.fromImageId != null) {
    if (!studioRoot) bad("NO_STORE", "fromImageId needs the studio store");
    const rec = readImage(studioRoot, args.fromImageId);
    src = {
      imageId: rec.imageId,
      rel: `studio:${rec.imageId}`,
      path: paths(studioRoot).imageFile(rec.imageId, rec.slug),
    };
  } else if (rels.length) {
    const rel = safeRepoPath(repoRoot, rels[0], "--source");
    src = { rel, path: join(repoRoot, rel) };
  } else bad("BAD_FIELD", "perceive needs a source (or fromImageId)");
  const size = statSync(src.path).size;
  if (size > LIMITS.sourceBytes)
    bad("TOO_LARGE", `the source is ${size} bytes (limit ${LIMITS.sourceBytes})`);
  const bytes = readFileSync(src.path);
  let h;
  try {
    h = readPngHeader(bytes);
  } catch (e) {
    bad("BAD_FIELD", `the source must be a PNG (${e.message})`);
  }
  if (h.bitDepth !== 8 || ![0, 2, 4, 6].includes(h.colorType) || h.interlace !== 0)
    bad("BAD_FIELD", "the source must be an 8-bit, non-interlaced grey/RGB(A) PNG");
  if (h.width > LIMITS.side || h.height > LIMITS.side || h.width * h.height > LIMITS.pixels)
    bad("TOO_LARGE", `the source is ${h.width}x${h.height} (limit ${LIMITS.side} a side)`);
  return { ...src, bytes, w: h.width, h: h.height };
}

function targetsOf(p, t, tag) {
  const boxes = (p.boxes ?? []).map((b, i) => ({ label: b.label ?? `box-${i + 1}`, box: b }));
  const points = (p.points ?? []).map((q, i) => ({ label: q.label ?? `point-${i + 1}`, point: q }));
  const all = [...boxes, ...points];
  if (all.length > LIMITS.targets)
    bad("BAD_FIELD", `${tag}: at most ${LIMITS.targets} boxes and points`);
  const seen = new Set();
  for (const x of all) {
    if (!LABEL_RE.test(x.label))
      bad("BAD_FIELD", `${tag}: label "${x.label}" must match ${LABEL_RE}`);
    if (seen.has(x.label)) bad("BAD_FIELD", `${tag}: label "${x.label}" is used twice`);
    seen.add(x.label);
    const b = x.box;
    if (b && (b.w < 1 || b.h < 1 || b.x + b.w > t.source.w || b.y + b.h > t.source.h))
      bad(
        "BAD_FIELD",
        `${tag}: box ${x.label} lies outside the ${t.source.w}x${t.source.h} source`,
      );
    const q = x.point;
    if (q && (q.x >= t.source.w || q.y >= t.source.h))
      bad("BAD_FIELD", `${tag}: point ${x.label} lies outside the source`);
  }
  return all;
}

/** The outputs an item writes: { kind, ext, studio, bpp, primary? }. */
export function outputsFor(mode, targets = []) {
  if (mode === "normals")
    return [
      { kind: "normal", ext: "png", studio: true, bpp: 4, primary: true },
      { kind: "normal-valid", ext: "png", studio: true, bpp: 4 },
    ];
  if (mode === "depth")
    return [
      { kind: "depth16", ext: "png", studio: false, bpp: 2, primary: true },
      { kind: "depth-valid", ext: "png", studio: false, bpp: 4 },
      { kind: "depth", ext: "json", studio: false, bpp: 0 },
      { kind: "depth-preview", ext: "png", studio: true, bpp: 4 },
    ];
  const per = targets.flatMap((x) => [
    { kind: `mask-${x.label}`, ext: "png", studio: true, bpp: 4 },
    { kind: `cutout-${x.label}`, ext: "png", studio: true, bpp: 4 },
  ]);
  return [
    { kind: "cutout", ext: "png", studio: true, bpp: 4, primary: true },
    ...(targets.length ? per : [{ kind: "mask", ext: "png", studio: true, bpp: 4 }]),
  ];
}

/** Where each output lands under `out`: the primary at `out`, siblings beside it. */
export function destinations(out, outputs) {
  if (!out) return [];
  const json = (k) => siblingOut(out, k).replace(/\.png$/i, ".json");
  return [
    ...outputs.map((o) => ({
      kind: o.kind,
      path: o.primary ? out : o.ext === "json" ? json(o.kind) : siblingOut(out, o.kind),
    })),
    { kind: "manifest", path: json("perception") },
  ];
}

function item(p, i, ctx) {
  const tag = `perceive item ${i + 1}`;
  if (!PERCEIVE_MODES.includes(p.mode))
    bad("BAD_FIELD", `${tag}: mode must be ${PERCEIVE_MODES.join(" | ")}`);
  const tier = p.tier ?? DEFAULTS[p.mode].tier;
  const thinking = (p.thinking ?? DEFAULTS[p.mode].thinking).toUpperCase();
  if (p.steer !== undefined && !STEERING[p.mode][p.steer])
    bad(
      "BAD_FIELD",
      `${tag}: steer must be one of ${Object.keys(STEERING[p.mode]).join(" | ") || "(none for mask)"}`,
    );
  const t = freezeTransform(ctx.src.w, ctx.src.h, tier);
  let prompt;
  let targets = [];
  let legend;
  if (p.mode === "mask") {
    const hasTargets = Boolean(p.boxes?.length || p.points?.length);
    if (Boolean(p.target) === hasTargets)
      bad("BAD_FIELD", `${tag}: a mask takes a target text OR boxes/points`);
    if (p.target) {
      if (p.target.length > LIMITS.text)
        bad("BAD_FIELD", `${tag}: target text over ${LIMITS.text} chars`);
      prompt = referringPrompt(p.target);
    } else {
      targets = targetsOf(p, t, tag);
      const spec = targets.map((x) => ({
        label: x.label,
        ...(x.box ? { box_2d: boxToPrompt(t, x.box) } : { point: pointToPrompt(t, x.point) }),
      }));
      ({ prompt, legend } = colorJsonPrompt(spec));
    }
  } else if (p.target || p.boxes?.length || p.points?.length)
    bad("BAD_FIELD", `${tag}: ${p.mode} takes no target`);
  else prompt = p.mode === "normals" ? normalsPrompt(p.steer) : depthPrompt(p.steer);
  const outputs = outputsFor(p.mode, targets);
  const bytes = outputs.reduce((s, o) => s + o.bpp * ctx.src.w * ctx.src.h, 0);
  if (bytes > LIMITS.outputBytes)
    bad("TOO_LARGE", `${tag}: outputs would total ${bytes} bytes (limit ${LIMITS.outputBytes})`);
  const out = i === 0 ? ctx.out : undefined;
  const entry =
    ctx.cfg?.costLedger?.pricing?.[PERCEPTION_MODEL] ?? GOOGLE_PER_IMAGE_USD[PERCEPTION_MODEL];
  const estimateUsd = perceptionEstimateUsd(entry, tier, thinking);
  return {
    prompt,
    label: `perceive-${p.mode}${i ? `-${i + 1}` : ""}`,
    backend: "google",
    model: PERCEPTION_MODEL,
    size: tier === "2K" ? "2048x2048" : "1024x1024",
    quality: "auto",
    background: "opaque",
    assetType: "background",
    seed: null,
    ...(out ? { out } : {}),
    refs: [
      {
        role: "background",
        path: ctx.src.path,
        rel: ctx.src.rel,
        ...(ctx.src.imageId ? { imageId: ctx.src.imageId } : {}),
      },
    ],
    usd: estimateUsd,
    probeUsd: 0,
    perception: {
      mode: p.mode,
      ...(p.target ? { target: p.target } : {}),
      ...(targets.length ? { targets, legend: legend.map((l) => l.color) } : {}),
      ...(p.steer ? { steer: p.steer } : {}),
      tier,
      thinking,
      transform: t,
      versions: {
        prompt: PROMPT_VERSION,
        transform: TRANSFORM_VERSION,
        decoder: DECODER_VERSION[p.mode],
      },
      source: {
        rel: ctx.src.rel,
        ...(ctx.src.imageId ? { imageId: ctx.src.imageId } : {}),
        w: ctx.src.w,
        h: ctx.src.h,
      },
      outputs: outputs.map(({ kind, ext, studio }) => ({ kind, ext, studio })),
      destinations: destinations(out, outputs),
      estimateUsd,
      worstCaseUsd: worstCaseUsd(entry, tier),
    },
  };
}

/** The job's perception items, every limit and destination checked. Writes nothing. */
export function perceptionItems(args, { repoRoot, cfg = {}, studioRoot } = {}) {
  const list = [args.perceive].flat();
  if (!list.length || list.length > LIMITS.items)
    bad("BAD_FIELD", `perceive takes 1-${LIMITS.items} items`);
  if (args.prompt || args.batch || args.layers || args.refs?.length)
    bad("BAD_FIELD", "perceive takes no prompt, batch, layers or refs: the template is fixed");
  const src = perceptionSource(args, { repoRoot, studioRoot });
  const out =
    args.out === undefined ? undefined : safeRepoPath(repoRoot, args.out, "--out", { out: true });
  if (out && !/\.png$/i.test(out)) bad("BAD_PATH", "--out must name a .png file");
  const items = list.map((p, i) => item(p, i, { src, out, cfg }));
  const dests = items.flatMap((it) => it.perception.destinations.map((d) => d.path));
  if (new Set(dests).size !== dests.length)
    bad("BAD_PATH", "two outputs would land on the same path");
  if (dests.includes(src.rel)) bad("BAD_PATH", "an output would overwrite the source");
  return items;
}

/** The stored plan for a perception job: the source pinned as a blob, the transform frozen. */
export function freezePerception(args, { studio, target, items, quote }) {
  const plan = {
    v: 1,
    action: "art_generate_image",
    job: true,
    subject: args.subject ?? args.characterId ?? "extract",
    characterId: null,
    fromImageId: args.fromImageId ?? null,
    items: items.map(({ refs: _r, ...it }) => it),
    refs: items.flatMap((it, i) => it.refs.map((r) => ({ ...r, item: i }))),
    artDirection: null,
    flags: { noTaste: true },
    quote,
    ...(target?.git ? { checkoutId: target.checkoutId } : {}),
  };
  return freezePlan(studio.root, plan, { repoRoot: studio.repoRoot ?? "." });
}
