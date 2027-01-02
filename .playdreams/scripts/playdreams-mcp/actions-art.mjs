// The art group's generate and take entries (Task 2.4), run in the host worker on the studio's own
// modules (image body parser + generateImage, take plan + generateTakes), so a tool call and a
// studio route refuse, price and reserve alike. deps = { studio, chat, login? }. Paid entries run
// only after invoke's approvals.check approved them; the approved requestId is the reservation's
// idempotency key, so a retry replays the same job. Non-paid take entries: actions-art-takes.mjs.
import { generateJob, JOB_SHAPE } from "../art-gen-job.mjs";
import { isJob, jobQuote, resolveJobPlan } from "../art-gen-job-plan.mjs";
import { blobPath, freezePlan } from "../art-plan-store.mjs";
import { withBackend } from "../image-backend-choice.mjs";
import {
  parseEstimateBody,
  parseGenerateBody,
  requestDigest,
} from "../sprite-studio-api-image-body.mjs";
import { batchEnvelope } from "../sprite-studio-api-image-envelope.mjs";
import { assertBackendKey, estimateBatchUsd } from "../sprite-studio-backends.mjs";
import { spendCaps } from "../sprite-studio-budget.mjs";
import { assertBindable, readImage } from "../sprite-studio-collection.mjs";
import { spawnGenerateCli } from "../sprite-studio-image-run.mjs";
import { generateImage, readArtDirection } from "../sprite-studio-images.mjs";
import { runPaid } from "../sprite-studio-paid-work.mjs";
import { paths } from "../sprite-studio-paths.mjs";
import { FRAME_SCHEMA } from "../sprite-studio-take-frames.mjs";
import { takeOffer, takeQuote } from "../sprite-studio-take-plan.mjs";
import {
  actorOf,
  approvedOf,
  keyOf,
  opId,
  retakeBody,
  runTakes,
  studioOf,
  takeBatchQuote,
} from "./actions-art-run.mjs";
import { actorEnv } from "./art-actor.mjs";
import { untrusted } from "./untrusted.mjs";

const ID = { type: "string", pattern: "^[a-z][a-z0-9-]{0,62}$" };
const TAKE_ID = { type: "string", pattern: "^t-[0-9]{3,6}$" };
const str = (maxLength, description) => ({ type: "string", maxLength, description });
const int = (minimum, maximum, description) => ({ type: "integer", minimum, maximum, description });
const closed = (properties, required = []) => ({
  type: "object",
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});
const TAKE_IDS = { characterId: ID, actionId: ID, takeId: TAKE_ID };
const IMAGE_SHAPE = {
  backend: str(64, "image backend (default: the studio default)"),
  model: str(64, "image model"),
  size: str(16, "e.g. 1024x1024"),
  quality: str(16, "the model's quality tier"),
  count: int(1, 8, "images in the batch"),
};
const TAKE_SHAPE = {
  model: str(64, "video model (default: Wan 2.2 on the configured provider)"),
  provider: str(16, "Wan 2.2 host override: runcomfy | dashscope (checked by the take plan)"),
  durationSec: int(1, 60, "clip length the model offers"),
  aspectRatio: str(16, "an aspect the model offers"),
  count: int(1, 4, "takes in the batch"),
  ...FRAME_SCHEMA,
};

/** The image body as the route parses it, plus its upper-bound quote. */
function imagePlan(args, deps) {
  const b = parseGenerateBody(withBackend(args, deps?.studio?.cfg));
  const est = estimateBatchUsd({ ...b, cfg: deps?.studio?.cfg ?? {} });
  return {
    b,
    quote: { usd: est.upperBoundUsd, backend: b.backend, model: b.model, count: b.count },
  };
}

/**
 * art_generate_image's stored plan: the parsed request and quote, with the chain source and the
 * art direction pinned by their bytes. No mounted store, nothing to pin (the handler refuses).
 */
function resolveImagePlan(args, deps) {
  const studio = deps?.studio;
  if (!studio?.root) return null;
  const { b, quote } = imagePlan(args, deps);
  const repoRoot = studio.repoRoot ?? ".";
  const refs = [];
  if (b.fromImageId != null) {
    const src = assertBindable(readImage(studio.root, b.fromImageId));
    const path = paths(studio.root).imageFile(src.imageId, src.slug);
    refs.push({ role: "character", imageId: src.imageId, path });
  }
  const art = readArtDirection(repoRoot);
  const artDirection = art.path ? { path: art.path } : null;
  const plan = { v: 1, action: "art_generate_image", ...b, refs, artDirection, quote };
  return freezePlan(studio.root, plan, { repoRoot });
}

const entry = (name, description, schema, handler, over = {}) => ({
  name,
  kind: "domain",
  paid: false,
  destructive: false,
  description,
  schema,
  handler,
  ...over,
});

const imageLabel = (a) => `image for ${a.subject ?? a.characterId ?? "the gallery"}`;

export const ART_ACTIONS = [
  entry(
    "art_quote",
    "Price a generation before asking for it: kind image (the image route's estimate: backend, model, size, quality, count) or take (model, durationSec, aspectRatio, count). Touches no ledger.",
    closed({
      kind: { type: "string", enum: ["image", "take"], default: "image" },
      ...IMAGE_SHAPE,
      ...TAKE_SHAPE,
    }),
    ({ kind, ...a }, deps) => {
      if (kind === "take") return takeQuote(takeOffer(deps?.studio ?? {}, a));
      const { backend, model, size, quality, count } = withBackend(a, deps?.studio?.cfg);
      const b = parseEstimateBody({ backend, model, size, quality, count });
      if (deps?.studio?.cfg?.secretsPresent) assertBackendKey(deps.studio.cfg, b.backend);
      const est = estimateBatchUsd({ ...b, cfg: deps?.studio?.cfg ?? {} });
      return { ...est, usd: est.upperBoundUsd, ...b };
    },
    { scope: "read", annotations: { readOnlyHint: true }, button: false },
  ),
  entry(
    "art_generate_image",
    "Generate reference images (paid). Above the approval line: needs_confirmation, a quote and the chat phrase; once the human approves (chat or studio), retry with approval_request.",
    closed({
      subject: { ...ID, description: "slug the image is filed under (required, or characterId)" },
      characterId: { ...ID, description: "alias of subject that also binds a stored character" },
      prompt: str(4000, "what to draw"),
      label: str(120, "a short name"),
      background: { type: "string", enum: ["transparent", "opaque"] },
      assetType: str(32, "a prompt-recipe asset type"),
      seed: { type: "integer", minimum: 0 },
      fromImageId: { type: "string", pattern: "^i-[0-9]{3,6}$" },
      ...IMAGE_SHAPE,
      ...JOB_SHAPE,
    }),
    async (args, deps, meta) => {
      const studio = studioOf(deps);
      if (meta.plan?.job || isJob(args)) {
        const job = () =>
          generateJob(studio, meta.plan, meta.planDigest, {
            idempotencyKey: keyOf(meta),
            actor: actorOf(deps, meta),
            actorEnv: actorEnv(actorOf(deps, meta)),
            approved: approvedOf(meta),
            // A job's --out lands in the call's resolved checkout only (plan 2026-11-18 §9).
            target: meta.target,
          });
        const { results, ...rest } = await runPaid(studio.paidWork, imageLabel(args), job);
        return { ...rest, ...untrusted({ results: results ?? [] }) };
      }
      const repoRoot = studio.repoRoot ?? ".";
      // The approved run executes the STORED plan: its request, its ref and art-direction blobs.
      const { v: _v, action: _a, refs, artDirection: ad, quote: _q, ...planned } = meta.plan ?? {};
      const b = { ...imagePlan(args, deps).b, ...(meta.plan ? planned : {}) };
      assertBackendKey(studio.cfg, b.backend);
      const art = meta.plan
        ? { path: ad ? blobPath(repoRoot, ad) : null, fingerprint: ad?.fingerprint ?? null }
        : readArtDirection(repoRoot);
      const env = actorEnv(actorOf(deps, meta));
      const runCli = studio.runCli ?? spawnGenerateCli;
      const generate = () =>
        generateImage(
          studio.root,
          {
            ...b,
            fromImagePath: refs?.[0] ? blobPath(repoRoot, refs[0]) : undefined,
            artDirectionPath: art.path,
            artDirectionFingerprint: art.fingerprint,
            idempotencyKey: keyOf(meta),
            requestDigest: requestDigest(b),
            operationId: opId(),
            runStartedAt: studio.runStartedAt,
            caps: studio.caps ?? spendCaps(studio.repoRoot ?? ".", process.env),
            approved: approvedOf(meta),
            cfg: studio.cfg,
            now: studio.now,
            actor: actorOf(deps, meta),
          },
          {
            runCli: (x) => runCli({ ...x, actorEnv: env }),
            repoRoot: studio.repoRoot,
            now: studio.now,
            paid: studio.paidWork,
          },
        );
      const out = await runPaid(studio.paidWork, imageLabel(args), generate);
      const { results, ...rest } = batchEnvelope(out);
      return { ...rest, ...untrusted({ results: results ?? [] }) };
    },
    {
      paid: true,
      // The store's image collection; a job's --out goes to meta.target (generateJob).
      scope: "write",
      target: "store",
      button: false,
      quote: (a, deps) => (isJob(a) ? jobQuote(a, deps) : imagePlan(a, deps).quote),
      resolve: async (a, deps) => (isJob(a) ? resolveJobPlan(a, deps) : resolveImagePlan(a, deps)),
      sampleArgs: { subject: "goblin", prompt: "a goblin", model: "gpt-image-2.5-flare" },
    },
  ),
  entry(
    "art_generate_take",
    "Generate animation takes for a character's action (paid video). Same approval flow as art_generate_image.",
    closed(
      {
        characterId: ID,
        actionId: ID,
        prompt: str(4000, "what happens in the clip"),
        ...TAKE_SHAPE,
      },
      ["characterId", "actionId", "prompt", "durationSec"],
    ),
    (args, deps, meta) => runTakes(args, deps, meta),
    {
      paid: true,
      // The store's image collection; a job's --out goes to meta.target (generateJob).
      scope: "write",
      target: "store",
      quote: takeBatchQuote,
      sampleArgs: { characterId: "goblin", actionId: "walk", prompt: "walks", durationSec: 5 },
    },
  ),
  entry(
    "art_retake",
    "Redo a stored take with its own request; prompt, model and count may override. Paid, same approval flow.",
    closed(
      {
        ...TAKE_IDS,
        prompt: str(4000, "a new prompt"),
        model: str(64, "once the user agreed"),
        count: int(1, 4, "takes"),
      },
      ["characterId", "actionId", "takeId"],
    ),
    (args, deps, meta) => runTakes(retakeBody(args, deps), deps, meta),
    {
      paid: true,
      // The store's image collection; a job's --out goes to meta.target (generateJob).
      scope: "write",
      target: "store",
      button: false,
      quote: (a, deps) => takeBatchQuote(retakeBody(a, deps), deps),
      sampleArgs: { characterId: "goblin", actionId: "walk", takeId: "t-001" },
    },
  ),
];
