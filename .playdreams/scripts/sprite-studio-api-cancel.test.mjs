// The cancel route (Task 12): POST job/<c>/<a>/<t>/cancel runs behind checkRequest (token + exact
// Host + Origin on the mutation) and answers the honest `{ ok, requested, providerConfirmed, ... }`
// the design names. A provider that confirms the cancel releases the reservation; one that cannot
// leaves the take running with the reservation RETAINED and billingStatus `unknown`. Every provider
// call is an injected stub — no live network, $0.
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
const MODEL = "gemini-omni-1.2-flash";

function makeRepo(prefix) {
  const repo = makeTempDir(prefix);
  writeTestBudget(repo);
  const root = join(repo, STORE_REL);
  initStore(root, { exec: () => ({ status: 0 }) });
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: ISO });
  addAction(root, "goblin", { actionId: "walk", label: "Walk", kind: "loop", now: ISO });
  return { repo, root };
}

function stubProvider(cancelFn) {
  return {
    info: {
      providerId: "google",
      models: [
        {
          id: MODEL,
          modes: [{ durationSec: 8, resolution: "720p", aspectRatio: "16:9", usd: 0.8 }],
        },
      ],
    },
    estimateCost: () => ({ currency: "USD", upperBoundUsd: 0.8, basis: "stub" }),
    async submit() {
      return { providerJobId: "prov-1", submittedAt: ISO(), providerState: "processing" };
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
    async cancel(id, ctx) {
      return cancelFn ? cancelFn(id, ctx) : { ok: false, reason: "cannot cancel" };
    },
  };
}

function ctxFor(root, repo, provider) {
  return {
    ...pickerCtx(root, repo),
    now: ISO,
    runStartedAt: RUN_STARTED,
    deps: { provider, providerCtx: { fetch: () => {}, apiKey: "k" }, autoDrive: false },
  };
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
  count: 1,
};
const KEY = { "idempotency-key": "sk_a" };

async function submitOne(ctx) {
  const r = await call(ctx, "POST", "generate", GEN, KEY);
  assert.equal(r.status, 202);
  assert.equal(r.json.submittedTakeIds[0], "t-001");
}

test("a provider-CONFIRMED cancel returns providerConfirmed:true and releases the reservation", async () => {
  const { repo, root } = makeRepo("ss-cancel-api-ok-");
  const ctx = ctxFor(
    root,
    repo,
    stubProvider(() => ({ ok: true })),
  );
  await submitOne(ctx);
  const r = await call(ctx, "POST", "job/goblin/walk/t-001/cancel", {}, KEY);
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.requested, true);
  assert.equal(r.json.providerConfirmed, true);
  assert.equal(r.json.jobState, "cancelled");
  // The reservation was released and the billing is a confirmed not-charged.
  const job = await call(ctx, "GET", "job/goblin/walk/t-001");
  assert.equal(job.json.billingStatus, "not-charged");
  assert.equal(job.json.reservedUsd, 0);
});

test("a provider that CANNOT cancel returns providerConfirmed:false, reservation RETAINED, unknown", async () => {
  const { repo, root } = makeRepo("ss-cancel-api-no-");
  const ctx = ctxFor(
    root,
    repo,
    stubProvider(() => ({
      ok: false,
      reason: "the provider cannot cancel an in-flight generation",
    })),
  );
  await submitOne(ctx);
  const r = await call(ctx, "POST", "job/goblin/walk/t-001/cancel", {}, KEY);
  assert.equal(r.status, 200);
  assert.equal(r.json.requested, true);
  assert.equal(r.json.providerConfirmed, false);
  assert.match(r.json.reason, /cannot cancel/);
  const job = await call(ctx, "GET", "job/goblin/walk/t-001");
  assert.equal(job.json.billingStatus, "unknown", "UNKNOWN is never converted to zero");
  assert.equal(job.json.reservedUsd, 0.8, "the possibly-charged reservation is retained");
});

test("checkRequest is enforced on the cancel route (token, Origin), and an unknown take is 404", async () => {
  const { repo, root } = makeRepo("ss-cancel-api-guard-");
  const ctx = ctxFor(
    root,
    repo,
    stubProvider(() => ({ ok: true })),
  );
  await submitOne(ctx);
  assert.equal(
    (
      await call(
        ctx,
        "POST",
        "job/goblin/walk/t-001/cancel",
        {},
        { ...KEY, "x-sprite-studio-token": "nope" },
      )
    ).status,
    403,
  );
  assert.equal(
    (await call(ctx, "POST", "job/goblin/walk/t-001/cancel", {}, { ...KEY, origin: "" })).status,
    403,
  );
  assert.equal((await call(ctx, "POST", "job/goblin/walk/t-404/cancel", {}, KEY)).status, 404);
});

test("only the cancel POST is served on the job/.../cancel path — GET and a bogus verb are not", async () => {
  const { repo, root } = makeRepo("ss-cancel-api-route-");
  const ctx = ctxFor(
    root,
    repo,
    stubProvider(() => ({ ok: true })),
  );
  await submitOne(ctx);
  // GET on the cancel path is not a route this module owns.
  assert.equal((await call(ctx, "GET", "job/goblin/walk/t-001/cancel")).status, 404);
  // A different 5th segment is not served either.
  assert.equal((await call(ctx, "POST", "job/goblin/walk/t-001/bogus", {}, KEY)).status, 404);
});
