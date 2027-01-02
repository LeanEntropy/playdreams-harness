// The money and key guarantees of the Omni adapter: what is refused before the network, which
// answers give the money back, and that the key never leaves in a message or to another host.
// Driven entirely by injected fixtures; no live call.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  API_BASE,
  baseCtx,
  fakeFetch,
  finished,
  jsonResponse,
  MP4,
  SECRET,
  validReq,
} from "./lib/omni-net-fixtures.mjs";
import { IDS, reserveOne, SUBMIT_OPTS, store } from "./lib/sprite-studio-take-fixtures.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { readEvents, replayLedger } from "./sprite-studio-ledger.mjs";
import { resumePaidJobs } from "./sprite-studio-paid-resume.mjs";
import { storeRoot } from "./sprite-studio-paths.mjs";
import { readTakeJob, submitTake } from "./sprite-studio-take-run.mjs";
import * as omni from "./video-providers/omni.mjs";
import { MAX_ANSWER_BYTES, readBounded } from "./video-providers/omni-answer.mjs";
import { MAX_BODY_BYTES } from "./video-providers/omni-request.mjs";

const file = (name, bytes) => {
  const path = join(makeTempDir("omni-bad-"), name);
  writeFileSync(path, bytes);
  return path;
};
const google = (status, code = "invalid_request") =>
  jsonResponse(status, { error: { code, message: `no: ${SECRET}` } });

// ── refused before the network ───────────────────────────────────────────────

test("a bad request, image, key or transport is refused before anything is sent or reserved", async () => {
  const start = (path) => validReq({ conditioningImages: { start: path } });
  const huge = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(MAX_BODY_BYTES)]);
  for (const [req, code, ctx = {}] of [
    [validReq({ clientRequestId: undefined }), "MISSING_CLIENT_REQUEST_ID"],
    [validReq({ clientRequestId: 5 }), "MISSING_CLIENT_REQUEST_ID"],
    [validReq({ prompt: "a knight walking" }), "MISSING_MAGENTA_SUFFIX"],
    [validReq({ durationSec: 15 }), "OFF_TABLE_MODE"],
    [validReq({ resolution: "1080p" }), "OFF_TABLE_MODE"],
    [start(join(makeTempDir("omni-no-"), "nope.png")), "CONDITIONING_UNREADABLE"],
    [start(file("text.png", "this is no picture")), "CONDITIONING_UNREADABLE"],
    [start(file("huge.jpg", huge)), "REQUEST_TOO_LARGE"],
    [validReq(), "MISSING_CREDENTIAL", { apiKey: "" }],
    [validReq(), "MISSING_CREDENTIAL", { apiKey: `${SECRET}\nx` }],
    [validReq(), "NO_TRANSPORT", { fetch: undefined }],
  ]) {
    const fetch = fakeFetch([]);
    await assert.rejects(omni.submit(req, baseCtx({ fetch, ...ctx })), (e) => {
      assert.equal(e.code, code);
      assert.equal(e.preNetwork, true);
      assert.ok(!e.message.includes(SECRET));
      return true;
    });
    assert.equal(fetch.calls.length, 0);
  }
  assert.equal(existsSync(storeRoot(process.cwd())), false, "no ledger was even created");
});

test("nothing a caller adds can change the paid request", async () => {
  const fetch = fakeFetch([{ response: () => jsonResponse(200, { id: "v1_x" }) }]);
  const ext = {
    google: { model: "evil", background: false, response_format: { duration: "15s" } },
  };
  await omni.submit(validReq({ ext }), baseCtx({ fetch }));
  assert.ok(!fetch.calls[0].init.body.includes("evil"));
  assert.equal(JSON.parse(fetch.calls[0].init.body).background, true);
});

// ── what an answer means for the money, through the take lifecycle ───────────

const REQ = validReq({ durationSec: 4 });
const USD = 0.33;
async function sendTake(post) {
  const root = store("omni-money-");
  reserveOne(root, { worstCaseUsd: USD, provider: "google", request: REQ });
  const opts = { ...SUBMIT_OPTS, request: REQ, modelId: REQ.modelId };
  Object.assign(opts, { estimatedUsd: USD, reservedUsd: USD });
  const fetch = fakeFetch([{ response: post }]);
  process.chdir(join(root, "..", "..", "..", ".."));
  const out = await submitTake(root, IDS, opts, { provider: omni, ctx: baseCtx({ fetch }) });
  return { root, out, rec: readTakeJob(root, IDS), sent: fetch.calls.length };
}
const held = (root) => replayLedger(readEvents(root)).totalAgainstCap;

test("a clear 4xx refusal by Google gives the money back", async () => {
  for (const [status, code] of [
    [400, "safety"],
    [401, "authentication"],
    [402, "payment_required"],
    [403, "permission_denied"],
    [404, "model_not_found"],
    [429, "quota_exceeded"],
  ]) {
    const { root, out, rec, sent } = await sendTake(() => google(status, code));
    assert.deepEqual([out.jobState, out.released, sent], ["failed", true, 1], code);
    assert.deepEqual([rec.billingStatus, held(root)], ["not-charged", 0]);
    assert.match(rec.error, new RegExp(`HTTP ${status} no: \\[redacted\\]`));
  }
});

test("a refusal wrapped in a list, as some Google endpoints answer, counts as one", async () => {
  const error = { code: 400, message: "API key not valid.", status: "INVALID_ARGUMENT" };
  const { root, rec } = await sendTake(() => jsonResponse(400, [{ error }]));
  assert.deepEqual([rec.billingStatus, held(root)], ["not-charged", 0]);
  assert.match(rec.error, /HTTP 400 API key not valid/);
});

test("any other failed answer stays counted and is not sent again", async () => {
  for (const [why, post] of [
    ["a 5xx", () => google(503, "service_unavailable")],
    ["a 408", () => google(408)],
    ["a 409", () => google(409, "aborted")],
    ["a 499", () => google(499, "cancelled")],
    ["a proxy's 403", () => new Response("<html>", { status: 403 })],
    ["a 400 without an error", () => jsonResponse(400, {})],
    [
      "a dropped connection",
      () => {
        throw new Error("socket hang up");
      },
    ],
  ]) {
    const { root, out, rec, sent } = await sendTake(post);
    assert.deepEqual([out.jobState, rec.billingStatus, sent], ["submitting", "unknown", 1], why);
    assert.equal(held(root), USD, why);
    const r = await resumePaidJobs({ root, cfg: {} });
    assert.equal(r.unknown.length, 1, why);
    assert.equal(held(root), USD, why);
  }
});

test("accepted without a usable job number is unknown: counted, closed, never sent again", async () => {
  const cut = new ReadableStream({
    start: (c) => {
      c.enqueue(Buffer.from('{"id":"v1_'));
      c.error(new Error("terminated"));
    },
  });
  for (const post of [
    () => jsonResponse(200, { status: "in_progress" }),
    () => jsonResponse(200, { id: "" }),
    () => jsonResponse(200, { id: 7 }),
    () => jsonResponse(200, { id: ".." }),
    () => jsonResponse(200, { id: "a b" }),
    () => jsonResponse(200, { id: "x".repeat(2000) }),
    () => new Response("not json"),
    () => new Response(cut),
  ]) {
    const { root, out, rec, sent } = await sendTake(post);
    assert.equal(out.jobState, "submitted-without-job-id");
    assert.deepEqual([rec.billingStatus, held(root), sent], ["unknown", USD, 1]);
  }
});

test("the job number is on disk when the submit returns, and another session collects by it", async () => {
  const { root, rec } = await sendTake(() => jsonResponse(200, { id: "v1_Ab=/+", status: "x" }));
  assert.deepEqual([rec.jobState, rec.providerJobId], ["submitted", "v1_Ab=/+"]);
  const fetch = fakeFetch([
    { response: () => jsonResponse(200, { status: "in_progress" }) },
    { response: () => jsonResponse(200, finished()) },
    { response: () => jsonResponse(200, finished()) },
  ]);
  const ctx = baseCtx({ fetch, probe: () => ({ durationSec: 4, width: 1280, height: 720 }) });
  const deps = { provider: omni, providerCtx: ctx, importFn: async () => ({ ok: true }) };
  const driveOpts = { delayMs: 1, record: () => {} };
  const r = await resumePaidJobs({ root, cfg: {}, deps: { ...deps, driveOpts } });
  await r.driving;
  const end = readTakeJob(root, IDS);
  assert.deepEqual([end.jobState, end.billingBasis], ["succeeded", "measured"]);
  assert.equal(held(root), 0.282216, "the real price replaces the reserved one");
  assert.ok(
    fetch.calls.every((c) => c.init.method === "GET"),
    "nothing was sent a second time",
  );
  assert.equal(fetch.calls[0].url, `${API_BASE}/interactions/v1_Ab%3D%2F%2B`);
});

// ── the key ──────────────────────────────────────────────────────────────────

test("a clip on another host is refused, so the key goes nowhere else", async () => {
  for (const uri of [
    "https://evil.example/v1beta/files/f1",
    "http://generativelanguage.googleapis.com/v1beta/files/f1",
    "https://generativelanguage.googleapis.com.evil.example/f1",
    "file:///etc/passwd",
    "nonsense",
  ]) {
    const fetch = fakeFetch([{ response: () => jsonResponse(200, finished({ uri })) }]);
    const path = join(makeTempDir("omni-host-"), "x.mp4");
    await assert.rejects(omni.fetchResult("v1_x", path, baseCtx({ fetch })), {
      code: "NO_ARTIFACT",
    });
    assert.equal(fetch.calls.length, 1);
  }
});

test("no message, address or returned value holds the key, whatever Google echoes", async () => {
  const said = [];
  const poll = (ctx) => omni.poll("v1_x", ctx);
  const echo = { code: SECRET, message: SECRET };
  for (const [call, response] of [
    [poll, () => google(500)],
    [poll, () => jsonResponse(200, { status: "failed", errors: [echo] })],
    [
      (ctx) => omni.fetchResult("v1_x", "x.mp4", ctx),
      () => jsonResponse(200, { status: "failed", errors: [echo] }),
    ],
  ]) {
    const fetch = fakeFetch([{ response }]);
    try {
      said.push(await call(baseCtx({ fetch })));
    } catch (e) {
      said.push({ message: e.message, stack: e.stack, ...e });
    }
    said.push(fetch.calls[0].url);
  }
  assert.ok(!JSON.stringify(said).includes(SECRET), JSON.stringify(said));
});

test("an answer over the limit is dropped while it is read", async () => {
  assert.ok(MAX_ANSWER_BYTES > 50 * MP4.length);
  let sent = 0;
  const endless = new ReadableStream({
    pull: (c) => {
      sent++;
      c.enqueue(new Uint8Array(1000));
    },
  });
  await assert.rejects(readBounded(new Response(endless), 5000), { code: "BAD_ANSWER" });
  assert.ok(sent < 20);
});
