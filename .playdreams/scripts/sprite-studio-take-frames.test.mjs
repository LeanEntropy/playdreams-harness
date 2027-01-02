// Start and end frames for a take: explicit gallery/collection picks are frozen as registry blobs,
// recorded on the take's job record with their hashes, and sent to the provider as the blob; an end
// frame is refused for a model without start+end conditioning, and the Generate modal disables its
// End slot for the same models. Every provider is an injected stub: no network, $0.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { recordArt } from "./art-registry-record.mjs";
import { makeRepo, NOW } from "./lib/sprite-studio-take-fixture.mjs";
import { encodePng } from "./png-codec.mjs";
import { addAction } from "./sprite-studio-actions.mjs";
import {
  endSlotFor,
  frameFields,
  renderFrameSlots,
} from "./sprite-studio-assets/generate-frames.js";
import { generateTakes } from "./sprite-studio-generate.mjs";
import { readJobRecord } from "./sprite-studio-jobs.mjs";
import { createCharacter } from "./sprite-studio-store-core.mjs";
import { planTakes, takeOpts } from "./sprite-studio-take-plan.mjs";
import { takeLocator } from "./sprite-studio-take-run.mjs";
import { WAN_22 } from "./video-model-profiles.mjs";
import { info as WAN_RUNCOMFY } from "./video-providers/wan-modes.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const MODE = { durationSec: 5, resolution: "480P", aspectRatio: "source", usd: 0.1 };
const MODELS = {
  both: {
    id: "stub-start-end",
    label: "Stub start+end",
    conditioning: ["start", "start+end"],
    modes: [MODE],
  },
  start: { id: "stub-start", label: "Stub start only", conditioning: ["start"], modes: [MODE] },
};

function stub(model) {
  const sent = [];
  return {
    sent,
    info: { providerId: "stub", models: [model] },
    estimateCost: () => ({ currency: "USD", upperBoundUsd: 0.1, basis: "stub" }),
    async submit(req) {
      sent.push(req);
      return { providerJobId: `p-${sent.length}`, submittedAt: NOW(), providerState: "processing" };
    },
  };
}

function rig(model) {
  const { repo, root } = makeRepo("ss-take-frames-");
  createCharacter(root, { id: "hero", displayName: "Hero", kind: "character" }, { now: NOW });
  addAction(root, "hero", { actionId: "walk", label: "Walk", kind: "loop", now: NOW });
  const art = (rel, v) => {
    mkdirSync(join(repo, rel, ".."), { recursive: true });
    const bytes = encodePng({ width: 4, height: 4, data: Buffer.alloc(64, v) });
    writeFileSync(join(repo, rel), bytes);
    return {
      artId: recordArt(repo, { files: [join(repo, rel)], origin: "hand-authored" }).artId,
      sha256: sha(bytes),
    };
  };
  const provider = stub(model);
  const ctx = { root, repoRoot: repo, deps: { provider, providerCtx: { apiKey: "k" } }, now: NOW };
  return {
    repo,
    root,
    ctx,
    provider,
    start: art("art/start.png", 10),
    end: art("art/end.png", 20),
  };
}

const body = (extra) => ({
  characterId: "hero",
  actionId: "walk",
  prompt: "walks",
  durationSec: 5,
  ...extra,
});

test("start/end slots recorded: frozen blobs with hashes on the take record, sent as the blob", async () => {
  const r = rig(MODELS.both);
  const plan = planTakes(r.ctx, body({ startImage: r.start.artId, endImage: r.end.artId }));
  assert.equal(plan.cond.conditioning, "start+end");
  assert.ok(
    plan.opArgs.frames.includes(`end:${r.end.sha256}`),
    "the hashes join the approval digest",
  );
  const out = await generateTakes(
    r.root,
    takeOpts({ ...r.ctx, runStartedAt: NOW() }, plan, {
      idempotencyKey: "k_1",
      operationId: "op_1",
      approved: true,
    }),
    { provider: r.provider, ctx: { apiKey: "k" }, iso: NOW },
  );
  const takeId = out.takeIds[0];
  const rec = readJobRecord(
    r.root,
    takeId,
    takeLocator(r.root, { characterId: "hero", actionId: "walk", takeId }),
  );
  assert.deepEqual(
    rec.conditioningRefs.map((x) => [x.role, x.sha256, x.artId, x.path]),
    [
      ["start", r.start.sha256, r.start.artId, "art/start.png"],
      ["end", r.end.sha256, r.end.artId, "art/end.png"],
    ],
  );
  const sentEnd = r.provider.sent[0].conditioningImages.end.split("\\").join("/");
  assert.match(
    sentEnd,
    /\.playdreams\/var\/art\/registry\/blobs\/[0-9a-f]{64}\.png$/,
    "the frozen blob, not the live file",
  );
  assert.equal(sha(readFileSync(sentEnd)), r.end.sha256);
});

test("an end frame is refused for a model without end-frame conditioning, before any reservation", () => {
  const r = rig(MODELS.start);
  assert.throws(() => planTakes(r.ctx, body({ endImage: r.end.artId })), {
    code: "END_FRAME_UNSUPPORTED",
  });
  const plan = planTakes(r.ctx, body({ startImage: r.start.artId }));
  assert.equal(plan.cond.conditioning, "start");
  assert.equal(plan.cond.conditioningRefs.length, 1);
  assert.throws(() => planTakes(r.ctx, body({ startImage: "../x.png" })), { code: "BAD_FIELD" });
});

test("the End slot is disabled, with its reason, for models without end-frame conditioning", () => {
  assert.equal(endSlotFor(MODELS.both).ok, true);
  const wan = WAN_RUNCOMFY.models[0];
  assert.deepEqual(wan.conditioning, ["start"]);
  const off = endSlotFor(wan);
  assert.equal(off.ok, false);
  assert.match(off.reason, /start frame only/);
  const html = renderFrameSlots(wan, { end: { id: "i-001" } });
  assert.match(html, /data-gf-slot="end" title="[^"]*start frame only/);
  // The button also carries its parity data-action (X0) between the two attributes.
  assert.match(html, /data-gf-pick="end"[^>]* disabled[ >]/);
  assert.doesNotMatch(html, /i-001/, "a model change drops an end pick it cannot use");
  assert.deepEqual(frameFields({ start: { id: "i-002" }, end: { id: "i-003" } }, wan), {
    startImage: "i-002",
  });
  assert.deepEqual(frameFields({ end: { id: "i-003" } }, MODELS.both), { endImage: "i-003" });
  assert.equal(WAN_22.endFrame.supported, false, "the knowledge module agrees");
});
