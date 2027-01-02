// The image surface's boundary: what it refuses, how it routes, and what it never leaks.
//
// A NEGATIVE CASE HERE VIOLATES STRUCTURE, not just a value. `count: 99` is a value a fixture
// could produce by accident; `count: "2"`, an array body and an unexpected field are shapes the
// client contract does not have, and they are what a boundary check actually guards.
//
// The checks the store ALSO performs are pinned with the collaborator stubbed permissive through
// `ctx.deps`: with the real store behind them, deleting the HTTP-layer copy would leave this
// suite green and the boundary unguarded. Every case also asserts the ledger stayed empty — a
// refusal that allocated an id or held a reserve is a refusal that cost money.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ctxFor, GEN, get, post, request, res } from "./lib/sprite-studio-api-image-testkit.mjs";
import { handleApi } from "./sprite-studio-api.mjs";
import { parseGenerateBody } from "./sprite-studio-api-image-body.mjs";
import { handleImageApi } from "./sprite-studio-api-images.mjs";
import { costReport } from "./sprite-studio-budget.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";

const noSpend = (ctx) => assert.deepEqual(costReport(ctx.root).events, []);

// A permissive stand-in for the collaborators, so a boundary assertion is about THIS layer.
const PERMISSIVE = {
  generateImage: async () => ({ operationId: "op", imageIds: [], reservedUsd: 0, results: [] }),
  readImageJob: () => ({ jobState: "succeeded" }),
};

// ------------------------------------------------------------------ structural refusals

test("a generate body of the wrong SHAPE is refused", async () => {
  const ctx = ctxFor("ss-apiimg-shape-");
  for (const body of [[GEN], "goblin", 7, null]) {
    const r = await post(ctx, body);
    assert.equal(r.statusCode, 400, JSON.stringify(body));
    assert.equal(r.json().code, "BAD_FIELD", JSON.stringify(body));
  }
  noSpend(ctx);
});

test("an unexpected field is refused rather than ignored", async () => {
  const ctx = ctxFor("ss-apiimg-extra-");
  const r = await post(ctx, { ...GEN, rev: 1 });
  assert.equal(r.statusCode, 400);
  assert.match(r.json().error, /rev/);
  noSpend(ctx);
});

test("count is refused unless it is an integer within the batch bound", async () => {
  const ctx = ctxFor("ss-apiimg-count-");
  // NaN and Infinity are included deliberately: JSON.stringify turns both into null, so a route
  // that treats null as "absent" would silently read a nonsense count as a batch of one.
  for (const count of ["2", 2.5, 0, -1, 99, Number.NaN, Number.POSITIVE_INFINITY, null, [2]]) {
    const r = await post(ctx, { ...GEN, count });
    assert.equal(r.statusCode, 400, String(count));
    assert.equal(r.json().code, "BAD_FIELD", String(count));
  }
  noSpend(ctx);
});

test("fromImageId is refused unless a canonical image id, and seed unless an integer", async () => {
  const ctx = ctxFor("ss-apiimg-nums-");
  for (const body of [
    // A malformed source id would reach planFor and be built into a filename; isImageId is total.
    { ...GEN, fromImageId: "r-001" },
    { ...GEN, fromImageId: "i-1" },
    { ...GEN, fromImageId: "../../x" },
    { ...GEN, fromImageId: "I-001" },
    { ...GEN, fromImageId: 1 },
    { ...GEN, fromImageId: true },
    { ...GEN, seed: "1e9" },
    { ...GEN, seed: 1.5 },
  ]) {
    const r = await post(ctx, body);
    assert.equal(r.statusCode, 400, JSON.stringify(body));
  }
  // A malformed source id is a BAD_ID specifically — the same refusal the repoint route gives.
  assert.equal((await post(ctx, { ...GEN, fromImageId: "i-1" })).json().code, "BAD_ID");
  // Refused at the boundary: nothing was reserved on any of these paths.
  noSpend(ctx);
});

test("size, quality, background, backend, model and assetType are closed vocabularies", async () => {
  const ctx = ctxFor("ss-apiimg-enum-");
  for (const body of [
    { ...GEN, size: "4096x4096" },
    { ...GEN, quality: "ultra" },
    { ...GEN, background: "chroma" },
    { ...GEN, backend: "midjourney" },
    { ...GEN, assetType: "meme" },
    { ...GEN, model: "definitely-not-a-model" },
    // A real model id, but not one this backend serves. estimateBatchUsd would call this
    // UNPRICED_MODEL — "we have no price" — when the truth is "that model is not on that backend".
    { ...GEN, backend: "google", model: "gpt-image-2.5-flare" },
    // Right type, wrong shape: an enum field that is not a string at all.
    { ...GEN, size: ["1024x1024"] },
  ]) {
    const r = await post(ctx, body);
    assert.equal(r.statusCode, 400, JSON.stringify(body));
    assert.equal(r.json().code, "BAD_FIELD", JSON.stringify(body));
  }
  noSpend(ctx);
});

test("the prompt and label are bounded strings, not whatever the wire sends", async () => {
  const ctx = ctxFor("ss-apiimg-strings-");
  for (const body of [
    { ...GEN, prompt: "" },
    { ...GEN, prompt: 7 },
    { ...GEN, prompt: "p".repeat(4001) },
    { ...GEN, label: "l".repeat(121) },
    { ...GEN, label: null },
  ]) {
    const r = await post(ctx, body);
    assert.equal(r.statusCode, 400, JSON.stringify(body).slice(0, 60));
  }
  noSpend(ctx);
});

test("an Idempotency-Key that is not a usable filename is refused at the boundary", async () => {
  const ctx = ctxFor("ss-apiimg-idemshape-");
  for (const key of ["sk/../a", "sk a", "", "k".repeat(200), "sk.a"]) {
    const r = await post(ctx, GEN, { "idempotency-key": key });
    assert.equal(r.statusCode, 400, JSON.stringify(key));
    assert.equal(r.json().code, "BAD_FIELD", JSON.stringify(key));
  }
  // A header sent twice arrives as an array, so there is no "the" key at all.
  assert.equal((await post(ctx, GEN, { "idempotency-key": ["a", "b"] })).statusCode, 400);
  noSpend(ctx);
});

test("subject replaces the required characterId, which stays an accepted alias", () => {
  const { characterId, ...rest } = GEN;
  const bySubject = parseGenerateBody({ ...rest, subject: "title-banner" });
  assert.equal(bySubject.subject, "title-banner");
  assert.equal(bySubject.characterId, null, "a subject alone binds no character");
  const byAlias = parseGenerateBody(GEN);
  assert.equal(byAlias.subject, characterId);
  assert.equal(byAlias.characterId, characterId);
  for (const body of [rest, { ...rest, subject: "Bad Slug" }])
    assert.throws(
      () => parseGenerateBody(body),
      (e) => e.code === "BAD_ID",
    );
});

test("the boundary refuses a bad characterId even when the store is stubbed permissive", async () => {
  const ctx = ctxFor("ss-apiimg-idboundary-", { deps: PERMISSIVE });
  for (const characterId of ["Goblin", "../goblin", "-x", "", 7, null]) {
    const r = await post(ctx, { ...GEN, characterId });
    assert.equal(r.statusCode, 400, JSON.stringify(characterId));
    assert.equal(r.json().code, "BAD_ID", JSON.stringify(characterId));
  }
  // The job route validates BOTH ids the same way, for the same reason.
  for (const path of ["images/job/Goblin/r-001", "images/job/goblin/R-001"]) {
    const r = await get(ctx, `/api/art-studio/${path}`);
    assert.equal(r.statusCode, 400, path);
    assert.equal(r.json().code, "BAD_ID", path);
  }
  noSpend(ctx);
});

// ------------------------------------------------------------------ routing

test("routing reads the raw path, so an encoded dot-segment cannot become /cost", async () => {
  const ctx = ctxFor("ss-apiimg-traversal-");
  for (const path of [
    "/api/art-studio/images/job/goblin/%2e%2e/%2e%2e/cost",
    "/api/art-studio/images/%2e%2e/cost",
    "/api/art-studio/images/backends/../../cost",
    "/api/art-studio/images/job/goblin/%2e%2e%2fr-001",
  ]) {
    // The claim is about BOTH routers together: `new URL()` resolves these to a path that IS a
    // route, so it is not enough that this module declines — the cost report must be unreachable
    // through either. Whichever one answers, what it returns is a refusal.
    const mine = res();
    const theirs = res();
    await handleImageApi(request("GET", path), mine, ctx);
    await handleApi(request("GET", path), theirs, ctx);
    for (const r of [mine, theirs]) {
      if (r.statusCode === null) continue; // declined; nothing was written to res
      assert.equal(r.json().ok, false, path);
      assert.ok(!("chargedUsd" in r.json()), path);
    }
  }
});

test("a path that merely starts with cost is not the cost report", async () => {
  const ctx = ctxFor("ss-apiimg-costprefix-");
  // Declined, not answered: `cost` is this surface's route EXACTLY, and the library router's
  // deferral expression — the same object, imported — hands over exactly that. A path neither
  // owns must fall to the library router's 404 rather than being claimed by both.
  for (const path of ["/api/art-studio/costly", "/api/art-studio/cost/all"]) {
    const r = res();
    assert.equal(await handleImageApi(request("GET", path), r, ctx), false, path);
    assert.equal(r.statusCode, null, path);
  }
  // The query string is not part of the route, though.
  assert.equal((await get(ctx, "/api/art-studio/cost?since=2026-01-01")).statusCode, 200);
});

test("the two routers partition the prefix: exactly one of them claims each path", async () => {
  // The invariant a shared IMAGE_PATHS exists to hold, asserted rather than assumed. A path both
  // decline is a 404 nobody writes; a path both claim is served by whichever runs first.
  const ctx = ctxFor("ss-apiimg-partition-");
  const paths = [
    "images/backends",
    "images/estimate",
    "images/generate",
    "images/job/goblin/r-001",
    "images/nope",
    "cost",
    "costly",
    "cost/all",
    "library",
    "character/goblin",
    "nope",
    // The spellings the property is actually in doubt for. The library router defers only when
    // the raw and parsed paths AGREE, so on a non-normalized path it keeps the request — and a
    // table of normalized paths alone can never fail on the case that breaks the partition.
    "images/%2e%2e/cost",
    "images/backends/../../cost",
    "images/job/goblin/%2e%2e/%2e%2e/cost",
    "character/%2e%2e/images/backends",
  ];
  for (const rest of paths) {
    const url = `/api/art-studio/${rest}`;
    const mine = res();
    const theirs = res();
    const a = await handleImageApi(request("GET", url), mine, ctx);
    const b = await handleApi(request("GET", url), theirs, ctx);
    assert.equal(a !== b, true, `${url}: images=${a} library=${b}`);
  }
});

test("a path outside this surface is declined so the dispatcher can try the next handler", async () => {
  const ctx = ctxFor("ss-apiimg-decline-");
  for (const path of ["/api/art-studio/library", "/art-studio", "/api/other/images/cost"]) {
    const r = res();
    assert.equal(await handleImageApi(request("GET", path), r, ctx), false, path);
    assert.equal(r.statusCode, null, path);
  }
  // A path this surface OWNS but does not implement is answered (404), never declined — the
  // library router defers everything under `images/` to us.
  const owned = res();
  assert.equal(
    await handleImageApi(request("GET", "/api/art-studio/images/nope"), owned, ctx),
    true,
  );
  assert.equal(owned.statusCode, 404);
});

test("HEAD mirrors GET on the read routes and is refused on the write ones", async () => {
  const ctx = ctxFor("ss-apiimg-head-");
  for (const path of ["/api/art-studio/cost", "/api/art-studio/images/backends"]) {
    assert.equal((await get(ctx, path, "HEAD")).statusCode, 200, path);
  }
  for (const path of ["/api/art-studio/images/generate", "/api/art-studio/images/estimate"]) {
    assert.equal((await get(ctx, path, "HEAD")).statusCode, 404, path);
  }
  noSpend(ctx);
});

test("an absent job is 404, not a 500", async () => {
  const ctx = ctxFor("ss-apiimg-nojob-");
  const r = await get(ctx, "/api/art-studio/images/job/goblin/i-009");
  assert.equal(r.statusCode, 404);
  assert.equal(r.json().code, "NOT_FOUND");
});

test("a retired model is refused before any reservation, with the models to use instead", async () => {
  const ctx = ctxFor("ss-apiimg-retired-");
  const r = await post(ctx, { ...GEN, model: "gpt-image-2" });
  assert.equal(r.statusCode, 400);
  assert.equal(r.json().code, "BAD_FIELD");
  assert.match(r.json().error, /gpt-image-2 can't be used any more.*gpt-image-2\.6-sunburst/);
  noSpend(ctx);
});

const RC_GPT = "openai/gpt-image-2/text-to-image";

test("quality is validated against the CHOSEN model's tiers, not the union", async () => {
  const ctx = ctxFor("ss-apiimg-tiers-");
  // xhigh and max are real tiers of the 2.5 family and are in the union QUALITIES, but
  // gpt-image-2 on RunComfy declares neither and the pricing table has no cell for them. Left to the
  // estimator this refuses as UNPRICED_MODEL — "we have no price" — when the truth is "that
  // model does not have that tier", the same complaint that justified the backend/model check.
  for (const quality of ["xhigh", "max"]) {
    const r = await post(ctx, { ...GEN, backend: "runcomfy", model: RC_GPT, quality });
    assert.equal(r.statusCode, 400, quality);
    assert.equal(r.json().code, "BAD_FIELD", quality);
    assert.match(r.json().error, /gpt-image-2/);
  }
  // And a tier the chosen model DOES declare still reaches the estimator, which owns pricing
  // (auto is a real 2.5 tier with no price: its cost depends on the generated image).
  const flare = await post(ctx, { ...GEN, model: "gpt-image-2.5-flare", quality: "auto" });
  assert.equal(flare.json().code, "UNPRICED_MODEL");
  noSpend(ctx);
});

test("a busy ledger lock is a 503, not a 500", async () => {
  // The route's own responsibility is the code -> status mapping; the lock itself is Task 12's
  // and waits ten seconds before giving up, which is not a thing to do inside a suite. So the
  // collaborator is made to throw exactly what a contended lock throws.
  const ctx = ctxFor("ss-apiimg-lockbusy-", {
    deps: {
      generateImage: async () => {
        throw new StoreError("LOCK_BUSY", "the ledger lock is held by pid 4242");
      },
    },
  });
  const r = await post(ctx);
  assert.equal(r.statusCode, 503);
  assert.equal(r.json().code, "LOCK_BUSY");
  noSpend(ctx);
});
