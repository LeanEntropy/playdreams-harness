// Wan 2.2 through the REAL take lifecycle and generate route, over an injected recorded transport —
// no live call, $0. Proves the money path books Wan like Omni (reserve $0.13 -> charged $0.13), a
// local timeout and a provider failure keep the reservation, the route conditions on the subject's
// primary reference and refuses a missing key / reference before reserving, cancel and reconcile
// find the take's own provider, and the RunComfy token appears in no output, record or ledger.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { request, res } from "./lib/sprite-studio-api-testkit.mjs";
import { pickerCtx } from "./lib/sprite-studio-take-fixture.mjs";
import {
  deps,
  IDS,
  ISO,
  reserveOne,
  SUBMIT_OPTS,
  store,
} from "./lib/sprite-studio-take-fixtures.mjs";
import { makeTempDir, writeTestBudget } from "./lib/test-tmp.mjs";
import {
  fakeFetch,
  jsonResponse,
  SECRET,
  videoResponse,
  wanCtx,
  wanReq,
} from "./lib/wan-net-fixtures.mjs";
import { encodePng } from "./png-codec.mjs";
import { addAction } from "./sprite-studio-actions.mjs";
import { handlePickerApi } from "./sprite-studio-api-picker.mjs";
import { allocateImageIds, putImage } from "./sprite-studio-collection.mjs";
import { readEvents, replayLedger } from "./sprite-studio-ledger.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";
import { reconcile } from "./sprite-studio-reconcile.mjs";
import { bindReference } from "./sprite-studio-references.mjs";
import { createCharacter, initStore } from "./sprite-studio-store-core.mjs";
import { advanceTake, readTakeJob, submitTake } from "./sprite-studio-take-run.mjs";
import * as wan from "./video-providers/wan.mjs";
import { WAN_MODEL_ID } from "./video-providers/wan-modes.mjs";

const OPTS = {
  ...SUBMIT_OPTS,
  request: wanReq({ clientRequestId: "crq_1" }),
  estimatedUsd: 0.13,
  reservedUsd: 0.13,
  providerId: "runcomfy",
  modelId: WAN_MODEL_ID,
};
const SUBMIT = { response: () => jsonResponse(200, { request_id: "req-9", status: "in_queue" }) };
const DONE = [
  { response: () => jsonResponse(200, { status: "completed" }) },
  { response: () => jsonResponse(200, { output: { video: "https://storage.example/v.mp4" } }) },
];

// Capture console.error for the leak check; the lifecycle logs provider trouble there.
const logged = [];
const origError = console.error;
console.error = (...a) => logged.push(a.join(" "));
process.on("exit", () => {
  console.error = origError;
});

function allText(dir) {
  let out = "";
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    out += statSync(p).isDirectory() ? allText(p) : readFileSync(p, "latin1");
  }
  return out;
}

async function submittedTake(prefix, script) {
  const root = store(prefix);
  reserveOne(root, { worstCaseUsd: 0.13, provider: "runcomfy", request: OPTS.request });
  const fetch = fakeFetch([SUBMIT, ...script]);
  const d = { ...deps(wan), ctx: wanCtx(fetch) };
  const sub = await submitTake(root, IDS, OPTS, d);
  assert.equal(sub.ok, true, JSON.stringify(sub));
  return { root, d, fetch };
}

test("a finished Wan take books exactly the $0.13 it reserved", async () => {
  const { root, d } = await submittedTake("wan-ok-", [
    ...DONE,
    ...DONE,
    { response: () => videoResponse() },
  ]);
  const out = await advanceTake(root, IDS, d);
  assert.equal(out.jobState, "succeeded", JSON.stringify(out));
  const rec = readTakeJob(root, IDS);
  assert.equal(rec.billingStatus, "charged");
  assert.equal(rec.actualUsd, 0.13);
  const totals = replayLedger(readEvents(root));
  assert.equal(totals.chargedUsd, 0.13);
  assert.equal(totals.totalAgainstCap, 0.13);
  assert.ok(!allText(root).includes(SECRET));
});

test("an overdue Wan take is asked about, never cancelled by itself, and keeps its reservation", async () => {
  const { root, d, fetch } = await submittedTake("wan-timeout-", [
    { response: () => jsonResponse(200, { status: "in_progress" }) },
  ]);
  const later = { ...d, now: () => Date.parse(ISO()) + 16 * 60_000 };
  const out = await advanceTake(root, IDS, later);
  assert.equal(out.jobState, "timed-out-unknown");
  assert.match(fetch.calls.at(-1).url, /\/requests\/req-9\/status$/);
  assert.equal(readTakeJob(root, IDS).billingStatus, "unknown");
  assert.equal(replayLedger(readEvents(root)).unknownUsd, 0.13);
});

test("a provider failure is booked charged at the reserved $0.13, never zeroed", async () => {
  const failed = { response: () => jsonResponse(200, { status: "failed", error: "worker oom" }) };
  const { root, d, fetch } = await submittedTake("wan-fail-", [failed]);
  const out = await advanceTake(root, IDS, d);
  assert.equal(out.jobState, "failed");
  const rec = readTakeJob(root, IDS);
  assert.equal(rec.billingStatus, "charged");
  assert.equal(rec.actualUsd, 0.13);
  const totals = replayLedger(readEvents(root));
  assert.equal(totals.chargedUsd, 0.13);
  assert.equal(totals.unknownUsd, 0);
  // settled: reconcile has nothing left to re-ask RunComfy about
  const report = await reconcile(root, { resolve: () => ({ provider: wan, ctx: d.ctx }) });
  assert.equal(fetch.calls.length, 2, "submit + one poll; reconcile makes no call");
  assert.equal(report.stillUnknown.length, 0);
});

test("a missing token is refused pre-network and the reservation released", async () => {
  const root = store("wan-nokey-");
  reserveOne(root, { worstCaseUsd: 0.13, provider: "runcomfy", request: OPTS.request });
  const fetch = fakeFetch([]);
  const out = await submitTake(root, IDS, OPTS, {
    ...deps(wan),
    ctx: wanCtx(fetch, { apiKey: "" }),
  });
  assert.equal(out.ok, false);
  assert.equal(out.released, true);
  assert.equal(fetch.calls.length, 0);
  assert.equal(replayLedger(readEvents(root)).totalAgainstCap, 0);
});

// ── the generate route ──────────────────────────────────────────────────────

const png = encodePng({ width: 4, height: 4, data: Buffer.alloc(64, 9) });

function repo(prefix, { reference = true } = {}) {
  const dir = makeTempDir(prefix);
  writeTestBudget(dir);
  const root = join(dir, STORE_REL);
  initStore(root, { exec: () => ({ status: 0 }) });
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: ISO });
  addAction(root, "goblin", { actionId: "walk", label: "Walk", kind: "loop", now: ISO });
  if (reference) {
    const [imageId] = allocateImageIds(root, 1, { now: ISO }).imageIds;
    putImage(root, {
      imageId,
      pngBytes: png,
      slug: "goblin",
      displayName: "Goblin",
      source: "generated",
      billing: { status: "charged", usd: 0.04, basis: "measured" },
      w: 4,
      h: 4,
      now: ISO,
    });
    bindReference(root, "goblin", { imageId, makePrimary: true, now: ISO });
  }
  return { dir, root };
}

async function call(ctx, method, path, body) {
  const r = res();
  const headers = { "idempotency-key": "sk_w" };
  await handlePickerApi(request(method, `/api/art-studio/${path}`, body, headers), r, ctx);
  return { status: r.statusCode, json: r.body ? JSON.parse(r.body) : null };
}

const GEN = {
  characterId: "goblin",
  actionId: "walk",
  prompt: "a goblin waves",
  model: WAN_MODEL_ID,
  durationSec: 5,
};
const routeCtx = (dir, root, over) => ({
  ...pickerCtx(root, dir),
  now: ISO,
  runStartedAt: "2026-09-15T00:00:00.000Z",
  ...over,
});

test("route: no RUNCOMFY_TOKEN is a 503 naming it, before any reservation", async () => {
  const { dir, root } = repo("wan-r-nokey-");
  const r = await call(routeCtx(dir, root, { cfg: {} }), "POST", "generate", GEN);
  assert.equal(r.status, 503);
  assert.match(r.json.error, /RUNCOMFY_TOKEN/);
  assert.equal(readEvents(root).length, 0);
});

test("route: a subject with no primary reference is a 409 before any reservation", async () => {
  const { dir, root } = repo("wan-r-noref-", { reference: false });
  const cfg = { _resolved: { runcomfyKey: SECRET } };
  const r = await call(routeCtx(dir, root, { cfg }), "POST", "generate", GEN);
  assert.equal(r.status, 409);
  assert.equal(r.json.code, "NO_REFERENCE");
  assert.equal(readEvents(root).length, 0);
  assert.ok(!r.json.error.includes(SECRET));
});

test("route: Wan is conditioned on the primary reference, priced $0.13, cancellable per take", async () => {
  const { dir, root } = repo("wan-r-ok-");
  const fetch = fakeFetch([
    {
      expect: ({ init }) => {
        const b = JSON.parse(init.body);
        assert.equal(b.img_url, `data:image/png;base64,${png.toString("base64")}`);
        assert.equal(b.resolution, "480P");
      },
      ...SUBMIT,
    },
    { response: () => jsonResponse(200, {}) },
    { response: () => jsonResponse(200, { status: "cancelled" }) },
  ]);
  const ctx = routeCtx(dir, root, { deps: { providerCtx: wanCtx(fetch), autoDrive: false } });
  const r = await call(ctx, "POST", "generate", GEN);
  assert.equal(r.status, 202, JSON.stringify(r.json));
  assert.equal(r.json.reservedUsd, 0.13);
  const rec = readTakeJob(root, { characterId: "goblin", actionId: "walk", takeId: "t-001" });
  assert.equal(rec.request.aspectRatio, "source");
  assert.equal(rec.request.conditioning, "start");
  const c = await call(ctx, "POST", "job/goblin/walk/t-001/cancel", {});
  assert.equal(c.json.providerConfirmed, true, JSON.stringify(c.json));
  assert.equal(replayLedger(readEvents(root)).totalAgainstCap, 0);
  assert.ok(!allText(root).includes(SECRET));
  assert.ok(!logged.join("\n").includes(SECRET), "no token in any logged line");
});
