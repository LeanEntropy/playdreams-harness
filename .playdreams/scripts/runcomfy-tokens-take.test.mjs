// RunComfy token failover through the REAL take lifecycle (submitTake -> advanceTake -> cancel /
// reconcile) over a recorded transport — no live call. The job record keeps the slot NAME of the
// token that submitted, every later call for that job uses that token, and no value is stored.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  deps,
  IDS,
  ISO,
  reserveOne,
  SUBMIT_OPTS,
  store,
} from "./lib/sprite-studio-take-fixtures.mjs";
import { fakeFetch, jsonResponse, videoResponse, wanCtx, wanReq } from "./lib/wan-net-fixtures.mjs";
import { cancelTake } from "./sprite-studio-take-cancel.mjs";
import { advanceTake, readTakeJob, submitTake } from "./sprite-studio-take-run.mjs";
import { providerCtxFor } from "./video-providers/index.mjs";
import * as wan from "./video-providers/wan.mjs";
import { WAN_MODEL_ID } from "./video-providers/wan-modes.mjs";

const P = "rc-TAKE-PRIMARY-11";
const S1 = "rc-TAKE-SPARE1-22";
const S2 = "rc-TAKE-SPARE2-33";
const CHAIN = [
  { slot: "primary", key: P },
  { slot: "spare1", key: S1 },
  { slot: "spare2", key: S2 },
];
const OPTS = {
  ...SUBMIT_OPTS,
  request: wanReq({ clientRequestId: "crq_tok" }),
  estimatedUsd: 0.13,
  reservedUsd: 0.13,
  providerId: "runcomfy",
  modelId: WAN_MODEL_ID,
};
const bearer = (c) => c.init.headers?.Authorization ?? null;
const R = (status, body) => ({ response: () => jsonResponse(status, body) });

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

// Submit through a chain whose primary refuses with `firstStatus`; `rest` scripts the later calls.
async function failedOverTake(prefix, firstStatus, rest) {
  const root = store(prefix);
  reserveOne(root, { worstCaseUsd: 0.13, provider: "runcomfy", request: OPTS.request });
  const fetch = fakeFetch([
    R(firstStatus, { detail: "no credit" }),
    R(200, { request_id: `${prefix}job`, status: "in_queue" }),
    ...rest,
  ]);
  const d = { ...deps(wan), ctx: wanCtx(fetch, { apiKey: P, apiKeys: CHAIN }) };
  const sub = await submitTake(root, IDS, OPTS, d);
  assert.equal(sub.ok, true, JSON.stringify(sub));
  return { root, d, fetch };
}

test("take: the record keeps the slot that submitted and the polls + download use its token", async () => {
  const { root, d, fetch } = await failedOverTake("tok-ok-", 402, [
    R(200, { status: "completed" }),
    R(200, { output: { video: "https://model-api.runcomfy.net/v1/files/v.mp4" } }),
    R(200, { status: "completed" }),
    R(200, { output: { video: "https://model-api.runcomfy.net/v1/files/v.mp4" } }),
    { response: () => videoResponse() },
  ]);
  const rec = readTakeJob(root, IDS);
  assert.equal(rec.tokenSlot, "spare1");
  const out = await advanceTake(root, IDS, d);
  assert.equal(out.jobState, "succeeded", JSON.stringify(out));
  assert.deepEqual(fetch.calls.slice(0, 2).map(bearer), [`Bearer ${P}`, `Bearer ${S1}`]);
  for (const c of fetch.calls.slice(2)) assert.equal(bearer(c), `Bearer ${S1}`, c.url);
  assert.equal(fetch.calls.filter((c) => c.init.method === "POST").length, 2);
  const text = allText(root);
  assert.ok(text.includes('"tokenSlot": "spare1"') || text.includes('"tokenSlot":"spare1"'));
  for (const k of [P, S1, S2]) assert.ok(!text.includes(k), "no token value on disk");
  for (const l of logged) for (const k of [P, S1, S2]) assert.ok(!l.includes(k));
});

// A wrapper that records the ctx.tokenSlot each job call is handed, so the RECORD path is proven
// even though this process's memory also knows the slot.
function spyWan(seen) {
  return {
    ...wan,
    poll: (id, ctx) => {
      seen.push(["poll", ctx.tokenSlot]);
      return wan.poll(id, ctx);
    },
    cancel: (id, ctx) => {
      seen.push(["cancel", ctx.tokenSlot]);
      return wan.cancel(id, ctx);
    },
  };
}

test("take: a restarted runner (fresh config ctx) polls with the slot the record names", async () => {
  const { root, d, fetch } = await failedOverTake("tok-restart-", 429, [
    R(200, { status: "in_progress" }),
  ]);
  const seen = [];
  const fresh = { ...d, provider: spyWan(seen), ctx: wanCtx(fetch, { apiKey: P, apiKeys: CHAIN }) };
  await advanceTake(root, IDS, fresh);
  assert.deepEqual(seen, [["poll", "spare1"]]);
  assert.equal(bearer(fetch.calls.at(-1)), `Bearer ${S1}`);
});

test("take: accepted then a failing poll is never resubmitted", async () => {
  const { root, d, fetch } = await failedOverTake("tok-pollfail-", 402, [
    R(401, { detail: "token revoked" }),
  ]);
  await advanceTake(root, IDS, d);
  const posts = fetch.calls.filter((c) => c.init.method === "POST");
  assert.equal(posts.length, 2, "1 refused + 1 accepted submit, nothing after");
  assert.equal(bearer(fetch.calls.at(-1)), `Bearer ${S1}`);
  assert.equal(readTakeJob(root, IDS).providerJobId, "tok-pollfail-job");
});

test("take: cancel asks with the token that submitted", async () => {
  const { root, d, fetch } = await failedOverTake("tok-cancel-", 402, [
    R(200, {}),
    R(200, { status: "cancelled" }),
  ]);
  const seen = [];
  await cancelTake(root, IDS, { provider: spyWan(seen), ctx: d.ctx, iso: ISO });
  assert.deepEqual(seen, [["cancel", "spare1"]]);
  const tail = fetch.calls.slice(2);
  assert.equal(tail.length, 2);
  for (const c of tail) assert.equal(bearer(c), `Bearer ${S1}`, c.url);
});

test("reconcile's real ctx carries the record's slot; a record without one gets none", () => {
  const cfg = {
    generation: { runcomfy: { apiBase: "https://model-api.runcomfy.net/v1" } },
    _resolved: { runcomfyKey: P, runcomfyChain: CHAIN },
  };
  assert.equal(providerCtxFor("runcomfy", cfg, { tokenSlot: "spare2" }).tokenSlot, "spare2");
  assert.equal("tokenSlot" in providerCtxFor("runcomfy", cfg, {}), false);
  const src = readFileSync(new URL("./sprite-studio-reconcile.mjs", import.meta.url), "utf8");
  assert.match(src, /providerCtxFor\(provider\.info\.providerId, cfg, rec \?\? \{\}\)/);
});
