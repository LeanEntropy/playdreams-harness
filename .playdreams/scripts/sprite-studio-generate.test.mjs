// The generate BATCH transaction (Task 10): the cap refusal names its totals, a replayed
// Idempotency-Key returns the ORIGINAL take ids with no second reservation and no second submit, a
// failed submit is never retried, and a count>1 batch with a mid-batch submit failure releases the
// un-submitted takes' reserved share and reports exactly which takes were submitted. Every provider
// call is an injected stub — no live network, $0.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { ROOMY } from "./lib/generator-spend-testkit.mjs";
import { makeTempDir, writeTestBudget } from "./lib/test-tmp.mjs";
import { addAction } from "./sprite-studio-actions.mjs";
import { generateTakes } from "./sprite-studio-generate.mjs";
import { readEvents } from "./sprite-studio-ledger.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";
import { createCharacter, initStore } from "./sprite-studio-store-core.mjs";

const ISO = () => "2026-09-15T10:00:00.000Z";
const RUN_STARTED = "2026-09-15T00:00:00.000Z";
const PRICE = 0.8;
const MODEL = "gemini-omni-1.2-flash";

function store(prefix) {
  const repo = makeTempDir(prefix);
  writeTestBudget(repo, ROOMY); // generateTakes applies the project's own limits
  const root = join(repo, STORE_REL);
  initStore(root, { exec: () => ({ status: 0 }) });
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: ISO });
  addAction(root, "goblin", { actionId: "walk", label: "Walk", kind: "loop", now: ISO });
  return root;
}

function makeProvider(overrides = {}) {
  const calls = { submit: [], poll: [] };
  return {
    calls,
    info: {
      providerId: "google",
      models: [
        {
          id: MODEL,
          modes: [{ durationSec: 8, resolution: "720p", aspectRatio: "16:9", usd: PRICE }],
        },
      ],
    },
    estimateCost:
      overrides.estimateCost ?? (() => ({ currency: "USD", upperBoundUsd: PRICE, basis: "stub" })),
    async submit(req, ctx) {
      calls.submit.push({ req, ctx });
      if (overrides.submit) return overrides.submit(req, ctx, calls.submit.length);
      return {
        providerJobId: `prov-${calls.submit.length}`,
        submittedAt: ISO(),
        providerState: "processing",
      };
    },
    async poll(id, ctx) {
      calls.poll.push({ id, ctx });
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

const baseOpts = (over = {}) => ({
  characterId: "goblin",
  actionId: "walk",
  model: MODEL,
  prompt: "a goblin walks",
  durationSec: 8,
  aspectRatio: "16:9",
  count: 1,
  operationId: "op_a",
  idempotencyKey: "sk_a",
  requestDigest: "digest-a",
  runStartedAt: RUN_STARTED,
  now: ISO,
  ...over,
});

const depsFor = (provider) => ({ provider, ctx: { fetch: () => {}, apiKey: "k" }, iso: ISO });
const releasedFor = (root, item) =>
  readEvents(root).filter((e) => e.kind === "released" && e.item === item);

test("the cap refusal is 402 and its body NAMES charged, reserved, the batch worst-case and the cap", async () => {
  const root = store("ss-gen-cap-");
  const provider = makeProvider();
  await assert.rejects(
    generateTakes(
      root,
      baseOpts({ count: 1, caps: { perRunUsd: 0.5, perDayUsd: 25 } }),
      depsFor(provider),
    ),
    (e) => {
      assert.equal(e.code, "BUDGET_EXCEEDED");
      assert.equal(e.httpStatus, 402);
      assert.match(e.message, /charged \$0\.000/);
      assert.match(e.message, /reserved \$0\.000/);
      assert.match(e.message, /this batch \$0\.800/);
      assert.match(e.message, /cap \$0\.5/);
      return true;
    },
  );
  // A refused reservation allocated nothing and submitted nothing.
  assert.equal(provider.calls.submit.length, 0);
  assert.equal(readEvents(root).length, 0);
});

test("a replayed Idempotency-Key returns the ORIGINAL take ids — no second reservation, no second submit", async () => {
  const root = store("ss-gen-replay-");
  const provider = makeProvider();
  const first = await generateTakes(root, baseOpts({ count: 2 }), depsFor(provider));
  assert.equal(first.replayed, false);
  assert.deepEqual(first.takeIds, ["t-001", "t-002"]);
  assert.equal(provider.calls.submit.length, 2);
  const reservedEvents = () => readEvents(root).filter((e) => e.kind === "reserved");
  assert.equal(reservedEvents().length, 1);

  const second = await generateTakes(
    root,
    baseOpts({ count: 2, operationId: "op_b" }),
    depsFor(provider),
  );
  assert.equal(second.replayed, true);
  assert.deepEqual(second.takeIds, ["t-001", "t-002"]);
  assert.deepEqual(second.submittedTakeIds, []);
  assert.equal(provider.calls.submit.length, 2, "no second submit on replay");
  assert.equal(reservedEvents().length, 1, "no second reservation on replay");
});

test("a failed submission is reported, never auto-resubmitted", async () => {
  const root = store("ss-gen-noretry-");
  const provider = makeProvider({
    submit: () => {
      throw Object.assign(new Error("gateway"), { code: "HTTP_ERROR", httpStatus: 502 });
    },
  });
  const out = await generateTakes(root, baseOpts({ count: 1 }), depsFor(provider));
  assert.equal(out.results[0].ok, false);
  assert.deepEqual(out.submittedTakeIds, []);
  assert.equal(
    provider.calls.submit.length,
    1,
    "the submit is attempted exactly once, never retried",
  );
});

test("I3: a throw AFTER the reservation commits is contained as a 202-safe result, never re-thrown", async () => {
  const root = store("ss-gen-i3-");
  const provider = makeProvider();
  // A post-submit exception (provider.submit succeeded, a later persistence step threw) escaping the
  // submit seam MUST be contained — the reservation is committed and money MAY be at stake, so the
  // endpoint answers 202 with a reconciliation result, never a 500.
  const out = await generateTakes(root, baseOpts({ count: 1 }), {
    ...depsFor(provider),
    submit: () => {
      throw new Error("post-submit persistence boom");
    },
  });
  assert.equal(out.replayed, false, "generateTakes RESOLVED — no throw reached the caller");
  assert.equal(out.results[0].ok, false);
  assert.equal(out.results[0].reconcile, true, "the take is flagged for reconciliation");
  assert.equal(out.results[0].jobState, "submitted-without-job-id");
  assert.deepEqual(out.submittedTakeIds, []);
  const events = readEvents(root);
  assert.equal(
    events.filter((e) => e.kind === "reserved").length,
    1,
    "the reservation is RETAINED",
  );
  assert.equal(
    releasedFor(root, "t-001").length,
    0,
    "a possibly-spent take is never released to zero",
  );
});

test("I4: generate reports the ACTUAL release outcome per take, not a blanket released:true", async () => {
  const root = store("ss-gen-i4-");
  const provider = makeProvider();
  const releasedIds = [];
  const out = await generateTakes(root, baseOpts({ count: 2 }), {
    ...depsFor(provider),
    submit: async () => ({ ok: false, jobState: "failed", error: "submit refused" }),
    // The release write FAILS: the share is not freed, so generate must report released:false.
    release: (_root, o) => {
      releasedIds.push(o.ids.takeId);
      return { ok: false, jobState: "failed", released: false };
    },
  });
  const t2 = out.results.find((r) => r.takeId === "t-002");
  assert.equal(
    t2.released,
    false,
    "a failed release is reported as false, never a claimed release",
  );
  assert.equal(t2.reconcile, true);
  assert.deepEqual(releasedIds, ["t-002"], "exactly the un-submitted take was handed to release");
});

test("count>1 mid-batch submit failure releases the un-submitted share and reports which submitted", async () => {
  const root = store("ss-gen-midbatch-");
  // take 1 submits; take 2 fails PRE-NETWORK (releases its own share); take 3 is never attempted.
  const provider = makeProvider({
    submit: (_req, _ctx, n) => {
      if (n === 2) throw Object.assign(new Error("no magenta"), { code: "MISSING_MAGENTA_SUFFIX" });
      return { providerJobId: `prov-${n}`, submittedAt: ISO(), providerState: "processing" };
    },
  });
  const out = await generateTakes(root, baseOpts({ count: 3 }), depsFor(provider));
  assert.equal(provider.calls.submit.length, 2, "take 3 is never submitted after take 2 failed");
  assert.deepEqual(out.submittedTakeIds, ["t-001"], "exactly the submitted take is reported");
  assert.equal(out.results.length, 3);
  assert.equal(out.results[1].ok, false);
  assert.equal(releasedFor(root, "t-002").length, 1, "the pre-network failure released take 2");
  assert.equal(releasedFor(root, "t-003").length, 1, "the un-submitted take 3 share is released");
  // take 1 alone still counts against the cap (submitted, unknown billing).
  assert.equal(releasedFor(root, "t-001").length, 0);
});
