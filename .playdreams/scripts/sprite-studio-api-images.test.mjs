// The money surface's contract, and what the LEDGER says after each way a request can fail.
//
// Every case here asserts both halves: what the client is told AND what /cost recorded. Those
// are two different claims, and a defect on a money path is exactly where they disagree — a
// refusal the ledger charged for, or a charge the client was told did not happen. The structural
// refusals, routing and leak cases live in sprite-studio-api-images-guards.test.mjs.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import {
  ctxFor,
  flakyCli,
  GEN,
  get,
  IDEM,
  NO_KEYS,
  post,
  request,
  res,
  TOKEN,
} from "./lib/sprite-studio-api-image-testkit.mjs";
import { cutout } from "./lib/sprite-studio-image-fixtures.mjs";
import { handleImageApi } from "./sprite-studio-api-images.mjs";
import { TOKEN_HEADER } from "./sprite-studio-auth.mjs";
import { costReport } from "./sprite-studio-budget.mjs";
import { readImage } from "./sprite-studio-collection.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

const EMPTY_LEDGER = { chargedUsd: 0, reservedUsd: 0, unknownUsd: 0, events: [], unresolved: [] };

test("GET /images/backends reports keys, models and the default", async () => {
  const r = await get(ctxFor("ss-apiimg-be-"), "/api/art-studio/images/backends");
  const body = r.json();
  assert.equal(body.ok, true);
  assert.equal(body.defaultModel, "gpt-image-2.5-flare");
  assert.equal(body.backends.find((b) => b.backend === "openai").keyPresent, true);
  // A disabled backend is reported WITH its reason rather than omitted: a shopfront that hides a
  // backend cannot tell the user which env var would enable it.
  const google = body.backends.find((b) => b.backend === "google");
  assert.equal(google.keyPresent, false);
  assert.match(google.disabledReason, /GEMINI_API_KEY/);
});

test("POST /images/estimate prices a batch without spending anything", async () => {
  const ctx = ctxFor("ss-apiimg-est-");
  const r = res();
  await handleImageApi(
    request("POST", "/api/art-studio/images/estimate", {
      model: "gpt-image-2.5-flare",
      size: "1024x1024",
      quality: "high",
      count: 3,
    }),
    r,
    ctx,
  );
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().count, 3);
  assert.ok(r.json().upperBoundUsd > 0);
  assert.equal(r.json().billingBasis, "declared");
  // An estimate is a quote, not a reservation: nothing may reach the ledger.
  assert.deepEqual(costReport(ctx.root), EMPTY_LEDGER);
});

test("the estimate body is validated too — a quote is not an excuse to skip the contract", async () => {
  const ctx = ctxFor("ss-apiimg-estguard-");
  for (const body of [{ count: 99 }, { size: "nope" }, { characterId: "goblin" }, [1]]) {
    const r = res();
    await handleImageApi(request("POST", "/api/art-studio/images/estimate", body), r, ctx);
    assert.equal(r.statusCode, 400, JSON.stringify(body));
  }
});

test("POST /images/generate requires an Idempotency-Key", async () => {
  const ctx = ctxFor("ss-apiimg-idem-");
  const r = await post(ctx, GEN, {});
  assert.equal(r.statusCode, 400);
  assert.equal(r.json().code, "BAD_FIELD");
  assert.match(r.json().error, /Idempotency-Key/);
  assert.deepEqual(costReport(ctx.root), EMPTY_LEDGER);
});

test("POST /images/generate returns 202 with the image ids and the reserve", async () => {
  const ctx = ctxFor("ss-apiimg-gen-");
  const r = await post(ctx);
  assert.equal(r.statusCode, 202);
  assert.deepEqual(r.json().imageIds, ["i-001"]);
  assert.ok(r.json().reservedUsd > 0);
  assert.equal(r.json().failedCount, 0);
  assert.equal(readCharacter(ctx.root, "goblin").identity.references.length, 1);
});

test("a chained generate reaches the provider conditioned on the bound image; a bad fromImageId is refused", async () => {
  const ctx = ctxFor("ss-apiimg-chain-");
  // An unchained generate first, to create and bind the source image i-001.
  const first = await post(ctx);
  assert.equal(first.statusCode, 202);
  assert.deepEqual(first.json().imageIds, ["i-001"]);
  const chargedAfterFirst = costReport(ctx.root).chargedUsd;

  // A malformed source id is refused at the boundary — a BAD_ID that reserves nothing, so the
  // ledger is unchanged from after the first (legitimate) spend.
  const bad = await post(
    ctx,
    { ...GEN, fromImageId: "not-an-image" },
    { "idempotency-key": "sk_x" },
  );
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().code, "BAD_ID");
  assert.equal(costReport(ctx.root).chargedUsd, chargedAfterFirst);

  // A chained generate conditions on i-001: the CLI seam is invoked with a --ref to that stored
  // image, proving the reference actually reached the provider rather than being silently dropped.
  let seenArgv = null;
  const chained = await post(
    {
      ...ctx,
      runCli: async ({ argv }) => {
        seenArgv = argv;
        const out = argv[argv.indexOf("--out") + 1];
        writeFileSync(out, cutout());
        return { code: 0, results: [{ ok: true, outPath: out, estCostUsd: 0.04 }] };
      },
    },
    { ...GEN, fromImageId: "i-001", prompt: "same character, 3/4 view" },
    { "idempotency-key": "sk_c" },
  );
  assert.equal(chained.statusCode, 202);
  assert.deepEqual(chained.json().imageIds, ["i-002"]);
  const ref = seenArgv[seenArgv.indexOf("--ref") + 1];
  assert.match(ref, /^character:.*i-001.*\.png$/);
  // And the stored image records the chain, not an unchained generate.
  const second = readImage(ctx.root, "i-002");
  assert.equal(second.generation.op, "edits");
  assert.equal(second.generation.derivedFrom, "i-001");
});

test("the default model APPLIED is the one /images/backends advertises", async () => {
  // The two must not diverge. A client that omits `model` is buying whatever this route decides,
  // and the only thing it was told about that decision is `defaultModel` on the backends route.
  // Deriving the applied default from a filtered array's [0] made them agree by coincidence.
  const ctx = ctxFor("ss-apiimg-defmodel-");
  const advertised = (await get(ctx, "/api/art-studio/images/backends")).json();
  const { model: _omitted, ...noModel } = GEN;
  assert.equal((await post(ctx, noModel)).statusCode, 202);
  const job = (await get(ctx, "/api/art-studio/images/job/goblin/i-001")).json();
  assert.equal(job.model, advertised.defaultModel);
  assert.equal(job.backendUsed, advertised.defaultBackend);
  assert.equal(job.model, "gpt-image-2.5-flare");
});

test("the estimate route defaults the same way and says what it priced", async () => {
  const ctx = ctxFor("ss-apiimg-defest-");
  const advertised = (await get(ctx, "/api/art-studio/images/backends")).json();
  const r = res();
  await handleImageApi(request("POST", "/api/art-studio/images/estimate", { count: 1 }), r, ctx);
  assert.equal(r.statusCode, 200);
  // A quote that does not name what it quoted cannot be checked against what is then bought.
  assert.equal(r.json().model, advertised.defaultModel);
  assert.equal(r.json().backend, advertised.defaultBackend);
});

test("GET /images/job surfaces what was bought, not only what it cost", async () => {
  const ctx = ctxFor("ss-apiimg-jobwhat-");
  await post(ctx);
  const j = (await get(ctx, "/api/art-studio/images/job/goblin/i-001")).json();
  assert.equal(j.model, "gpt-image-2.5-flare");
  assert.equal(j.size, "1024x1024");
  assert.equal(j.quality, "high");
  assert.equal(j.backendUsed, "openai");
});

test("an unknown character is 404 and reserves nothing", async () => {
  const ctx = ctxFor("ss-apiimg-nochar-");
  const r = await post(ctx, { ...GEN, characterId: "nosuchguy" });
  assert.equal(r.statusCode, 404);
  assert.equal(r.json().code, "NOT_FOUND");
  // readCharacter runs ahead of reserve(), so the refusal predates any allocation.
  assert.deepEqual(costReport(ctx.root), EMPTY_LEDGER);
});

test("a batch over the cap is refused 402, naming the cap and the totals", async () => {
  const ctx = ctxFor("ss-apiimg-cap-", { caps: { perRunUsd: 0.001, perDayUsd: 0.001 } });
  const r = await post(ctx, { ...GEN, count: 2 });
  assert.equal(r.statusCode, 402);
  assert.equal(r.json().code, "BUDGET_EXCEEDED");
  assert.match(r.json().error, /cap \$0.001/);
  // A refusal allocates nothing: no ids, no reservation, no reference slots.
  assert.deepEqual(costReport(ctx.root), EMPTY_LEDGER);
  assert.equal(readCharacter(ctx.root, "goblin").identity.references.length, 0);
});

test("no configured backend is 503 NO_BACKEND and reserves nothing", async () => {
  const ctx = ctxFor("ss-apiimg-nobackend-", { cfg: NO_KEYS });
  const r = await post(ctx);
  assert.equal(r.statusCode, 503);
  assert.equal(r.json().code, "NO_BACKEND");
  assert.match(r.json().error, /OPENAI_API_KEY/);
  // The whole point of the 503: it fires BEFORE the reservation, so nothing is spent or held.
  // "we did not ask" is a different signal from "we asked and were refused" (which is a 202).
  assert.deepEqual(costReport(ctx.root), EMPTY_LEDGER);
  assert.equal(readCharacter(ctx.root, "goblin").identity.references.length, 0);
});

test("a provider refusal keeps the earlier items and still records the spend", async () => {
  const ctx = ctxFor("ss-apiimg-partial-", { runCli: flakyCli() });
  const r = await post(ctx, { ...GEN, count: 2 });
  // 202, not 5xx: the reservation committed, so a status that invites a bare retry would invite
  // a second spend. The per-item outcome carries the failure instead.
  assert.equal(r.statusCode, 202);
  const body = r.json();
  assert.deepEqual(body.imageIds, ["i-001", "i-002"]);
  assert.equal(body.ok, false);
  // UNRESOLVED, not merely failed. The provider was asked and answered with no billing figure, so
  // its share is `unknownUsd` on the ledger below — money that may or may not be gone. Counting it
  // as a plain failure would tell the client the opposite of what the ledger records.
  assert.equal(body.unresolvedCount, 1);
  assert.equal(body.failedCount, 0);
  // Everywhere else on this surface `ok:false` comes with an envelope. Without one, a generic
  // client error handler finds `body.error === undefined` and either reports nothing or invents
  // something — on the one response that has already spent money.
  assert.equal(body.code, "NEEDS_RECONCILIATION");
  assert.match(body.error, /1 of 2/);
  assert.equal(body.results[0].ok, true);
  assert.equal(body.results[1].ok, false);
  // The failed item's billing is SURFACED, not swallowed.
  assert.equal(body.results[1].billingStatus, "unknown");
  // And the ledger agrees: one charge, and the refused item's share still counts against the cap
  // as unknown rather than quietly becoming zero.
  const c = costReport(ctx.root);
  assert.equal(c.chargedUsd, 0.038);
  assert.ok(c.unknownUsd > 0);
  assert.equal(c.unresolved.length, 1);
  // The earlier item's reference is RETAINED — a failed item does not reject the batch.
  assert.equal(readCharacter(ctx.root, "goblin").identity.references.length, 1);
});

test("GET /images/job reports the four billing numbers", async () => {
  const ctx = ctxFor("ss-apiimg-job-");
  await post(ctx);
  const j = (await get(ctx, "/api/art-studio/images/job/goblin/i-001")).json();
  assert.equal(j.jobState, "succeeded");
  assert.equal(j.billingStatus, "charged");
  assert.equal(j.actualUsd, 0.038);
  assert.equal(j.reservedUsd, 0);
  assert.equal(j.billingBasis, "measured");
  assert.equal(j.backendUsed, "openai");
  assert.ok("estimatedUsd" in j);
});

test("a failed item's job record reports the failure and its unresolved reservation", async () => {
  const ctx = ctxFor("ss-apiimg-jobfail-", { runCli: flakyCli() });
  await post(ctx, { ...GEN, count: 2 });
  const j = (await get(ctx, "/api/art-studio/images/job/goblin/i-002")).json();
  assert.equal(j.jobState, "timed-out-unknown");
  assert.equal(j.billingStatus, "unknown");
  assert.ok(j.reservedUsd > 0);
  assert.match(j.error, /provider refused/);
  assert.equal(j.result, null);
});

test("GET /cost reports charged, reserved and unknown as three separate totals", async () => {
  const ctx = ctxFor("ss-apiimg-cost-");
  await post(ctx);
  const c = (await get(ctx, "/api/art-studio/cost")).json();
  assert.equal(c.chargedUsd, 0.038);
  assert.equal(c.reservedUsd, 0);
  assert.equal(c.unknownUsd, 0);
  assert.ok(Array.isArray(c.events));
});

test("GET /cost honours ?since without letting it become part of the route", async () => {
  const ctx = ctxFor("ss-apiimg-since-");
  await post(ctx);
  const all = (await get(ctx, "/api/art-studio/cost")).json();
  const later = (await get(ctx, "/api/art-studio/cost?since=2030-01-01T00:00:00.000Z")).json();
  assert.ok(all.events.length > 0);
  assert.deepEqual(later.events, []);
  assert.equal(later.chargedUsd, 0);
});

test("the image surface refuses a request with a form content type or no token", async () => {
  const ctx = ctxFor("ss-apiimg-sec-");
  const form = await post(ctx, GEN, { ...IDEM, "content-type": "text/plain" });
  assert.equal(form.statusCode, 415);
  const noToken = request("GET", "/api/art-studio/cost");
  delete noToken.headers[TOKEN_HEADER];
  const r = res();
  await handleImageApi(noToken, r, ctx);
  assert.equal(r.statusCode, 403);
  assert.ok(!r.body.includes(TOKEN));
});
