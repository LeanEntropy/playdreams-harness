// RunComfy token failover: the shared chain (lib/runcomfy-tokens.mjs), provider availability, and
// the Wan 2.2 video adapter. Mock HTTP only — no paid call. The image backend's half lives in
// runcomfy-tokens-image.test.mjs, the take lifecycle's in runcomfy-tokens-take.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildConfig, resolveConfig } from "./jen-config.mjs";
import {
  ctxForJob,
  hasRunComfyToken,
  isFailoverStatus,
  runcomfyTokenChain,
} from "./lib/runcomfy-tokens.mjs";
import { fakeFetch, jsonResponse, wanCtx, wanReq } from "./lib/wan-net-fixtures.mjs";
import { listBackends } from "./sprite-studio-backends.mjs";
import { providerCtxFor, videoModelTable } from "./video-providers/index.mjs";
import * as wan from "./video-providers/wan.mjs";

const P = "rc-PRIMARY-0001";
const S1 = "rc-SPARE1-0002";
const S2 = "rc-SPARE2-0003";
const CHAIN = [
  { slot: "primary", key: P },
  { slot: "spare1", key: S1 },
  { slot: "spare2", key: S2 },
];
const bearer = (call) => call.init.headers.Authorization;
const ctx = (fetch, over = {}) => wanCtx(fetch, { apiKey: P, apiKeys: CHAIN, ...over });
const ok = (id) => ({ response: () => jsonResponse(200, { request_id: id, status: "in_queue" }) });
const reject = (status) => ({ response: () => jsonResponse(status, { detail: "refused" }) });
const cfgFor = (env) => resolveConfig(buildConfig(env), env);

// Quiet the failover notice; keep what it said for the no-value check.
const notices = [];
const origError = console.error;
console.error = (...a) => notices.push(a.join(" "));
process.on("exit", () => {
  console.error = origError;
});

test("the chain is primary, _1, _2 — only the set, non-empty ones, in order", () => {
  assert.deepEqual(
    runcomfyTokenChain({ RUNCOMFY_TOKEN: P, RUNCOMFY_TOKEN_1: "", RUNCOMFY_TOKEN_2: S2 }),
    [
      { slot: "primary", key: P },
      { slot: "spare2", key: S2 },
    ],
  );
  assert.deepEqual(runcomfyTokenChain({}), []);
  for (const s of [401, 402, 403, 429]) assert.equal(isFailoverStatus(s), true, String(s));
  for (const s of [400, 404, 422, 500, 503]) assert.equal(isFailoverStatus(s), false, String(s));
});

test("only spares set -> RunComfy is available everywhere the (no token) greying reads", () => {
  const env = { RUNCOMFY_TOKEN_1: S1, RUNCOMFY_TOKEN_2: S2 };
  assert.equal(hasRunComfyToken(env), true);
  const cfg = cfgFor(env);
  assert.equal(cfg.secretsPresent.runcomfy, true);
  assert.equal(cfg._resolved.runcomfyKey, S1, "the first spare stands in for the primary");
  assert.equal(listBackends(cfg).find((b) => b.backend === "runcomfy").keyPresent, true);
  const row = videoModelTable({ secretsPresent: cfg.secretsPresent }).find(
    (r) => r.providerId === "runcomfy",
  );
  assert.equal(row.keyPresent, true);
  assert.deepEqual(
    providerCtxFor("runcomfy", cfg).apiKeys.map((t) => t.slot),
    ["spare1", "spare2"],
  );
});

test("no token set -> RunComfy is not available", () => {
  const cfg = cfgFor({});
  assert.equal(hasRunComfyToken({}), false);
  assert.equal(cfg.secretsPresent.runcomfy, false);
  assert.equal(listBackends(cfg).find((b) => b.backend === "runcomfy").keyPresent, false);
  const row = videoModelTable({ secretsPresent: cfg.secretsPresent }).find(
    (r) => r.providerId === "runcomfy",
  );
  assert.equal(row.keyPresent, false);
});

test("Wan: 402 on the primary -> spare1 submits and the slot is returned", async () => {
  const fetch = fakeFetch([reject(402), ok("req-a")]);
  const out = await wan.submit(wanReq(), ctx(fetch));
  assert.equal(out.providerJobId, "req-a");
  assert.equal(out.tokenSlot, "spare1");
  assert.deepEqual(fetch.calls.map(bearer), [`Bearer ${P}`, `Bearer ${S1}`]);
});

test("Wan: 429 on the primary and spare1 -> spare2", async () => {
  const fetch = fakeFetch([reject(429), reject(429), ok("req-b")]);
  const out = await wan.submit(wanReq(), ctx(fetch));
  assert.equal(out.tokenSlot, "spare2");
  assert.deepEqual(fetch.calls.map(bearer), [`Bearer ${P}`, `Bearer ${S1}`, `Bearer ${S2}`]);
});

test("Wan: 401/403 fail over too; an exhausted chain surfaces the last refusal", async () => {
  const fetch = fakeFetch([reject(401), reject(403), reject(402)]);
  await assert.rejects(wan.submit(wanReq(), ctx(fetch)), (e) => {
    assert.equal(e.code, "INSUFFICIENT_CREDITS");
    for (const k of [P, S1, S2]) assert.ok(!e.message.includes(k));
    return true;
  });
  assert.equal(fetch.calls.length, 3, "each token tried once, none retried");
});

test("Wan: 500 on the primary -> no failover", async () => {
  const fetch = fakeFetch([reject(500)]);
  await assert.rejects(wan.submit(wanReq(), ctx(fetch)), { code: "HTTP_ERROR" });
  assert.equal(fetch.calls.length, 1);
});

test("Wan: a bad-request 4xx and a network error -> no failover", async () => {
  const bad = fakeFetch([reject(400)]);
  await assert.rejects(wan.submit(wanReq(), ctx(bad)), { code: "HTTP_ERROR" });
  assert.equal(bad.calls.length, 1);
  const down = fakeFetch([
    {
      response: () => {
        throw new Error("ETIMEDOUT");
      },
    },
  ]);
  await assert.rejects(wan.submit(wanReq(), ctx(down)), /ETIMEDOUT/);
  assert.equal(down.calls.length, 1);
});

test("Wan: accepted, then a failing poll -> no resubmit on any token", async () => {
  const fetch = fakeFetch([ok("req-c"), reject(429)]);
  const c = ctx(fetch);
  const sub = await wan.submit(wanReq(), c);
  await assert.rejects(wan.poll(sub.providerJobId, c), { code: "RESOURCE_EXHAUSTED" });
  const posts = fetch.calls.filter((x) => x.init.method === "POST");
  assert.equal(posts.length, 1, "the paid submit happened once");
  assert.equal(fetch.calls.length, 2);
});

test("Wan: polling and the result use the token that submitted the job", async () => {
  const fetch = fakeFetch([
    reject(402),
    ok("req-d"),
    { response: () => jsonResponse(200, { status: "completed" }) },
    { response: () => jsonResponse(200, { output: { video: "https://storage.example/v.mp4" } }) },
  ]);
  const c = ctx(fetch);
  const sub = await wan.submit(wanReq(), c);
  const st = await wan.poll(sub.providerJobId, c);
  assert.equal(st.state, "succeeded");
  assert.deepEqual(fetch.calls.slice(2).map(bearer), [`Bearer ${S1}`, `Bearer ${S1}`]);
});

test("Wan: a fresh process polls with the slot the job record names", async () => {
  const fetch = fakeFetch([
    { response: () => jsonResponse(200, { status: "in_progress" }) },
    { response: () => jsonResponse(200, { status: "in_queue" }) },
  ]);
  const rec = { providerJobId: "req-never-seen-here", tokenSlot: "spare2" };
  await wan.poll(rec.providerJobId, ctxForJob(ctx(fetch), rec));
  assert.equal(bearer(fetch.calls[0]), `Bearer ${S2}`);
  // A job from before the chain (no slot) polls with the first token.
  await wan.poll("req-legacy", ctxForJob(ctx(fetch), { providerJobId: "req-legacy" }));
  assert.equal(bearer(fetch.calls[1]), `Bearer ${P}`);
});

test("Wan: a record slot that is no longer set is refused, never swapped for another token", async () => {
  const fetch = fakeFetch([]);
  const c = ctxForJob(ctx(fetch, { apiKeys: CHAIN.slice(0, 1) }), { tokenSlot: "spare1" });
  await assert.rejects(wan.poll("req-e", c), { code: "MISSING_CREDENTIAL" });
  assert.equal(fetch.calls.length, 0);
});

test("the failover notice names slots only, never a token value", () => {
  assert.ok(
    notices.some((n) => /primary token rejected the submit \(HTTP 402\); trying spare1/.test(n)),
  );
  for (const n of notices) for (const k of [P, S1, S2]) assert.ok(!n.includes(k));
});
