// The generate route (Task 10): POST generate reserves + submits behind checkRequest and answers
// 202 with the take ids; the cap is a 402 naming its totals; a box with no provider key is 503
// BEFORE the reservation; the Idempotency-Key is required and replays the original ids; GET job
// returns the take's live state and the four billing numbers; checkRequest is enforced on both
// routes and only generate+job are served. Every provider call is an injected stub — no live net, $0.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { request, res } from "./lib/sprite-studio-api-testkit.mjs";
import { pickerCtx } from "./lib/sprite-studio-take-fixture.mjs";
import { makeTempDir, writeTestBudget } from "./lib/test-tmp.mjs";
import { addAction } from "./sprite-studio-actions.mjs";
import { handlePickerApi } from "./sprite-studio-api-picker.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";
import { createCharacter, initStore } from "./sprite-studio-store-core.mjs";

const ISO = () => "2026-09-15T10:00:00.000Z";
const RUN_STARTED = "2026-09-15T00:00:00.000Z";
const MODEL = "veo-3.1-fast-generate-preview";

function makeRepo(prefix) {
  const repo = makeTempDir(prefix);
  writeTestBudget(repo);
  const root = join(repo, STORE_REL);
  initStore(root, { exec: () => ({ status: 0 }) });
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: ISO });
  addAction(root, "goblin", { actionId: "walk", label: "Walk", kind: "loop", now: ISO });
  return { repo, root };
}

function stubProvider(overrides = {}) {
  const calls = { submit: [] };
  return {
    calls,
    info: {
      providerId: "google",
      models: [
        {
          id: MODEL,
          modes: overrides.modes ?? [
            { durationSec: 8, resolution: "720p", aspectRatio: "16:9", usd: 0.8 },
          ],
        },
      ],
    },
    estimateCost: () => ({ currency: "USD", upperBoundUsd: 0.8, basis: "stub" }),
    async submit(req) {
      calls.submit.push(req);
      if (overrides.submit) return overrides.submit(req, calls.submit.length);
      return {
        providerJobId: `prov-${calls.submit.length}`,
        submittedAt: ISO(),
        providerState: "processing",
      };
    },
    async poll() {
      return {
        state: "running",
        progress: null,
        billing: { status: "unknown", usd: null },
        error: null,
        raw: {},
      };
    },
    async fetchResult() {
      return {
        bytes: 8,
        sha256: "x",
        mimeType: "video/mp4",
        durationSec: 8,
        width: 1280,
        height: 720,
      };
    },
    async cancel() {
      return { ok: false };
    },
  };
}

function ctxFor(root, repo, deps, over = {}) {
  return { ...pickerCtx(root, repo), now: ISO, runStartedAt: RUN_STARTED, deps, ...over };
}

async function call(ctx, method, path, body, headers) {
  const r = res();
  const owned = await handlePickerApi(
    request(method, `/api/art-studio/${path}`, body, headers),
    r,
    ctx,
  );
  return { owned, status: r.statusCode, json: r.body ? JSON.parse(r.body) : null };
}

const GEN = {
  characterId: "goblin",
  actionId: "walk",
  prompt: "a goblin walks",
  durationSec: 8,
  count: 2,
};
const KEY = { "idempotency-key": "sk_a" };

test("POST generate reserves + submits and answers 202 with the take ids and reserved cost", async () => {
  const { repo, root } = makeRepo("ss-apigen-ok-");
  const provider = stubProvider();
  const ctx = ctxFor(root, repo, {
    provider,
    providerCtx: { fetch: () => {}, apiKey: "k" },
    autoDrive: false,
  });
  const r = await call(ctx, "POST", "generate", GEN, KEY);
  assert.equal(r.status, 202);
  assert.deepEqual(r.json.takeIds, ["t-001", "t-002"]);
  assert.equal(r.json.reservedUsd, 1.6);
  // The per-take results in the message: a submit that failed on a loaded machine (seen once, cause
  // not captured) must say why next time instead of just `[]`.
  assert.deepEqual(
    r.json.submittedTakeIds,
    ["t-001", "t-002"],
    `per-take results: ${JSON.stringify(r.json.results)}`,
  );
  assert.equal(provider.calls.submit.length, 2);
  // The provider prompt carries the forced magenta suffix.
  assert.match(provider.calls.submit[0].prompt, /#FF00FF magenta background/);
});

test("M5: an OFF-TABLE (model, duration, aspect) tuple is a 400 BEFORE reserve, not a later 500", async () => {
  const { repo, root } = makeRepo("ss-apigen-offtable-");
  // 8s exists only for 16:9; 9:16 exists only for 4s. (8s, 9:16) passes the independent duration and
  // aspect checks but is off the mode TABLE — it must be a 400 before the ledger is ever touched.
  const provider = stubProvider({
    modes: [
      { durationSec: 8, resolution: "720p", aspectRatio: "16:9", usd: 0.8 },
      { durationSec: 4, resolution: "720p", aspectRatio: "9:16", usd: 0.4 },
    ],
  });
  const ctx = ctxFor(root, repo, {
    provider,
    providerCtx: { fetch: () => {}, apiKey: "k" },
    autoDrive: false,
  });
  const r = await call(
    ctx,
    "POST",
    "generate",
    { ...GEN, count: 1, durationSec: 8, aspectRatio: "9:16" },
    KEY,
  );
  assert.equal(r.status, 400);
  assert.equal(r.json.code, "BAD_FIELD");
  assert.match(r.json.error, /offerable modes/);
  assert.equal(provider.calls.submit.length, 0, "nothing was submitted for an off-table tuple");
});

test("the cap is a 402 whose body names the totals, BEFORE any submit", async () => {
  const { repo, root } = makeRepo("ss-apigen-cap-");
  const provider = stubProvider();
  const ctx = ctxFor(
    root,
    repo,
    {
      provider,
      providerCtx: { fetch: () => {}, apiKey: "k" },
      autoDrive: false,
    },
    { caps: { perRunUsd: 0.5, perDayUsd: 25 } },
  );
  const r = await call(ctx, "POST", "generate", { ...GEN, count: 1 }, KEY);
  assert.equal(r.status, 402);
  assert.equal(r.json.code, "BUDGET_EXCEEDED");
  assert.match(r.json.error, /cap \$0\.5/);
  assert.match(r.json.error, /charged \$0\.000/);
  assert.match(r.json.error, /reserved \$0\.000/);
  assert.match(r.json.error, /this batch \$0\.800/);
  assert.equal(provider.calls.submit.length, 0);
});

test("a box with no provider key is 503 NO_BACKEND before the reservation", async () => {
  const { repo, root } = makeRepo("ss-apigen-nokey-");
  // No injected provider and no cfg → realProviderCtx resolves an empty key.
  const ctx = ctxFor(root, repo, undefined);
  // The default model is Wan 2.2 (5 s only).
  const r = await call(ctx, "POST", "generate", { ...GEN, durationSec: 5, count: 1 }, KEY);
  assert.equal(r.status, 503);
  assert.equal(r.json.code, "NO_BACKEND");
});

test("the Idempotency-Key is required, and a replay returns the original take ids", async () => {
  const { repo, root } = makeRepo("ss-apigen-idem-");
  const provider = stubProvider();
  const deps = { provider, providerCtx: { fetch: () => {}, apiKey: "k" }, autoDrive: false };
  const missing = await call(ctxFor(root, repo, deps), "POST", "generate", GEN);
  assert.equal(missing.status, 400, "no Idempotency-Key is refused");

  const first = await call(ctxFor(root, repo, deps), "POST", "generate", GEN, KEY);
  assert.equal(first.status, 202);
  const replay = await call(ctxFor(root, repo, deps), "POST", "generate", GEN, KEY);
  assert.equal(replay.status, 202);
  assert.equal(replay.json.replayed, true);
  assert.deepEqual(replay.json.takeIds, first.json.takeIds);
  assert.equal(provider.calls.submit.length, 2, "the replay submits nothing new");
});

test("GET job returns the take's live state and the four billing numbers", async () => {
  const { repo, root } = makeRepo("ss-apigen-job-");
  const provider = stubProvider();
  const ctx = ctxFor(root, repo, {
    provider,
    providerCtx: { fetch: () => {}, apiKey: "k" },
    autoDrive: false,
  });
  await call(ctx, "POST", "generate", { ...GEN, count: 1 }, KEY);
  const r = await call(ctx, "GET", "job/goblin/walk/t-001");
  assert.equal(r.status, 200);
  assert.equal(r.json.jobState, "submitted");
  assert.equal(r.json.estimatedUsd, 0.8);
  assert.equal(r.json.reservedUsd, 0.8);
  assert.equal(r.json.billingStatus, "unknown");
  assert.equal(r.json.actualUsd, null);
  assert.equal(r.json.progress, null, "no provider progress → indeterminate in the UI");
});

test("checkRequest is enforced on both routes, and only generate + job are served", async () => {
  const { repo, root } = makeRepo("ss-apigen-guard-");
  const provider = stubProvider();
  const ctx = ctxFor(root, repo, {
    provider,
    providerCtx: { fetch: () => {}, apiKey: "k" },
    autoDrive: false,
  });
  // Bad token, bad Host, bad Origin all reject before any work.
  assert.equal(
    (await call(ctx, "POST", "generate", GEN, { ...KEY, "x-sprite-studio-token": "nope" })).status,
    403,
  );
  assert.equal(
    (await call(ctx, "POST", "generate", GEN, { ...KEY, host: "evil.example" })).status,
    403,
  );
  assert.equal((await call(ctx, "POST", "generate", GEN, { ...KEY, origin: "" })).status, 403);
  assert.equal(
    (
      await call(ctx, "GET", "job/goblin/walk/t-001", undefined, {
        "x-sprite-studio-token": "nope",
      })
    ).status,
    403,
  );
  assert.equal(provider.calls.submit.length, 0);
  // A malformed job path (wrong segment count / non-canonical take id) is not served.
  assert.equal((await call(ctx, "GET", "job/goblin/walk")).status, 404);
  assert.equal((await call(ctx, "GET", "job/goblin/walk/t-1")).status, 400);
});
