// The spending cap inside the video adapters: whatever route imports submit(), nothing paid is sent
// unless the owner's limits admit it, and a reservation the studio already holds is used, once,
// instead of being charged again. The network is stubbed throughout.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { enterBudgetProject, ROOMY } from "./lib/generator-spend-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";
import { addAction } from "./sprite-studio-actions.mjs";
import { generateTakes } from "./sprite-studio-generate.mjs";
import { readEvents, replayLedger } from "./sprite-studio-ledger.mjs";
import { storeRoot } from "./sprite-studio-paths.mjs";
import { createCharacter, initStore } from "./sprite-studio-store-core.mjs";
import { PROVIDERS } from "./video-providers/index.mjs";
import { appendMagentaSuffix } from "./video-providers/prompt-suffix.mjs";

const START = join(makeTempDir("vps-"), "start.png");
writeFileSync(START, encodePng({ width: 1, height: 1, data: Buffer.from([1, 2, 3, 255]) }));
const MODE = {
  google: {
    modelId: "gemini-omni-1.2-flash",
    durationSec: 4,
    resolution: "720p",
    aspectRatio: "16:9",
    usd: 0.33,
  },
  runcomfy: {
    modelId: "wan-ai/wan-2-2/image-to-video",
    durationSec: 5,
    resolution: "480p",
    aspectRatio: "source",
    usd: 0.13,
  },
  dashscope: {
    modelId: "wan2.2-i2v-plus",
    durationSec: 5,
    resolution: "480p",
    aspectRatio: "source",
    usd: 0.101,
  },
};
const ACCEPTED = {
  google: { id: "j-1", status: "in_progress" },
  runcomfy: { request_id: "j-1", status: "in_queue" },
  dashscope: { output: { task_id: "j-1", task_status: "PENDING" } },
};
const FAILED = {
  google: { status: "failed" },
  runcomfy: { status: "cancelled" },
  dashscope: { output: { task_status: "FAILED" } },
};
const DONE = {
  google: {
    status: "completed",
    steps: [{ type: "model_output", content: [{ type: "video", data: "AAAA" }] }],
  },
  dashscope: { output: { task_status: "SUCCEEDED", video_url: "https://x/v.mp4" } },
};
// Google's refusal counts only with its own error object: a proxy can answer 4xx too.
const REFUSAL = {
  google: { error: { code: "invalid_request", message: "bad" } },
  runcomfy: { message: "bad" },
  dashscope: { message: "bad" },
};
const json = (status, body) => new Response(JSON.stringify(body), { status });

const reqOf = (id, over = {}) => {
  const { usd: _u, ...mode } = MODE[id];
  return {
    ...mode,
    prompt: appendMagentaSuffix("a knight walking in place"),
    conditioning: "start",
    conditioningImages: { start: START },
    clientRequestId: "crq-1",
    ...over,
  };
};
/** A transport that counts the paid POSTs; `post` / `get` answer them. */
function net(id, { post = () => json(200, ACCEPTED[id]), get } = {}) {
  const fetch = async (_url, init) => {
    if (init?.method === "POST") {
      fetch.posts++;
      return post(fetch.posts);
    }
    return get();
  };
  fetch.posts = 0;
  return { fetch, apiKey: "k" };
}
const events = () => readEvents(storeRoot(process.cwd()));
const kinds = () => events().map((e) => e.kind);
const held = () => Math.round(replayLedger(events()).totalAgainstCap * 1e6) / 1e6;

for (const [id, provider] of Object.entries(PROVIDERS)) {
  const { usd, modelId } = MODE[id];

  test(`${id}: a $0 limit, or no budget at all, means no paid call`, async () => {
    for (const cap of [
      { perRunUsd: 0 },
      { perDayUsd: 0 },
      { monthlyBudgetUsd: 0 },
      { ...ROOMY, perModelMonthlyUsd: { [modelId]: 0 } },
    ]) {
      enterBudgetProject(cap);
      const ctx = net(id);
      await assert.rejects(provider.submit(reqOf(id), ctx), (e) => {
        assert.match(e.code, /BUDGET|APPROVAL/);
        assert.equal(e.preNetwork, true, "the take lifecycle may release on it");
        return true;
      });
      assert.equal(ctx.fetch.posts, 0, JSON.stringify(cap));
    }
    enterBudgetProject(null);
    const ctx = net(id);
    await assert.rejects(provider.submit(reqOf(id), ctx), { code: "BUDGET_NOT_SET" });
    assert.equal(ctx.fetch.posts, 0);
  });

  test(`${id}: a direct submit reserves its price; the poll settles it once`, async () => {
    enterBudgetProject();
    const ctx = net(id, { get: () => json(200, FAILED[id]) });
    const { providerJobId } = await provider.submit(reqOf(id), ctx);
    assert.deepEqual(kinds(), ["reserved", "submitted"]);
    assert.equal(held(), usd);
    await provider.poll(providerJobId, ctx);
    await provider.poll(providerJobId, ctx);
    // Alibaba documents that a failure is free, and RunComfy's here was cancelled; Google says neither.
    const end = id === "google" ? "charged" : "released";
    assert.deepEqual(kinds(), ["reserved", "submitted", end], "settled once");
    assert.equal(held(), id === "google" ? usd : 0);
    enterBudgetProject();
    if (!DONE[id]) return;
    const ok = net(id, { get: () => json(200, DONE[id]) });
    await provider.submit(reqOf(id), ok);
    await provider.poll("j-1", ok);
    assert.equal(kinds().at(-1), "charged");
    assert.equal(held(), usd);
  });

  test(`${id}: a refusal gives the money back, an unknown outcome keeps it held`, async () => {
    enterBudgetProject();
    const flaky = net(id, {
      post: (n) => (n === 1 ? json(400, REFUSAL[id]) : json(200, ACCEPTED[id])),
    });
    await assert.rejects(provider.submit(reqOf(id), flaky));
    assert.equal(held(), 0, "the provider said no: nothing was billed");
    await provider.submit(reqOf(id), flaky);
    assert.equal(held(), usd, "the retry reserves for itself");
    for (const post of [
      () => json(500, {}),
      () => json(200, {}),
      () => {
        throw new Error("socket hang up");
      },
    ]) {
      enterBudgetProject();
      await assert.rejects(provider.submit(reqOf(id), net(id, { post })));
      assert.equal(held(), usd, "it may have been billed");
    }
  });

  test(`${id}: the studio's reservation is drawn once, never charged twice`, async () => {
    const project = enterBudgetProject();
    const root = storeRoot(project);
    initStore(root, { cwd: project });
    const now = () => new Date().toISOString();
    createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now });
    addAction(root, "goblin", { actionId: "walk", label: "Walk", kind: "loop", now });
    const ctx = net(id);
    const refs = [];
    const spy = {
      ...provider,
      submit: (r, c) => {
        refs.push(c.spendItem);
        return provider.submit(r, c);
      },
    };
    const { modelId: model, usd: _u, ...mode } = MODE[id];
    const out = await generateTakes(
      root,
      {
        characterId: "goblin",
        actionId: "walk",
        model,
        ...mode,
        prompt: "walks",
        conditioning: "start",
        conditioningImages: { start: START },
        count: 2,
        operationId: "op_a",
        idempotencyKey: "sk_a",
        runStartedAt: "2026-01-01T00:00:00.000Z",
      },
      { provider: spy, ctx },
    );
    assert.equal(out.submittedTakeIds.length, 2, JSON.stringify(out.results));
    assert.equal(ctx.fetch.posts, 2);
    assert.equal(events().filter((e) => e.kind === "reserved").length, 1);
    assert.equal(events().filter((e) => e.kind === "drawn").length, 2);
    assert.equal(held(), Math.round(usd * 2 * 1e6) / 1e6);
    // The same reservation again, and one that holds another call: refused before the network.
    await assert.rejects(provider.submit(reqOf(id), { ...ctx, spendItem: refs[0] }), (e) => {
      assert.equal(e.code, "RESERVATION_INVALID");
      assert.notEqual(e.preNetwork, true, "that money may be spent: never released on this");
      return true;
    });
    await assert.rejects(provider.submit(reqOf(id), { ...ctx, spendItem: "op_nope/t-001" }), {
      code: "RESERVATION_INVALID",
    });
    assert.equal(ctx.fetch.posts, 2);
  });
}

test("generateTakes with no caps uses the project's limits, not the $5 / $25 fallback", async () => {
  const project = enterBudgetProject({ ...ROOMY, perRunUsd: 0.1 });
  const root = storeRoot(project);
  initStore(root, { cwd: project });
  const ctx = net("runcomfy");
  const { modelId: model, usd: _u, ...mode } = MODE.runcomfy;
  const opts = {
    characterId: "goblin",
    actionId: "walk",
    model,
    ...mode,
    prompt: "walks",
    conditioning: "start",
    conditioningImages: { start: START },
    count: 1,
    operationId: "op_a",
    idempotencyKey: "sk_a",
    runStartedAt: "2026-01-01T00:00:00.000Z",
  };
  await assert.rejects(generateTakes(root, opts, { provider: PROVIDERS.runcomfy, ctx }), {
    code: "BUDGET_EXCEEDED",
  });
  assert.equal(ctx.fetch.posts, 0);
});
