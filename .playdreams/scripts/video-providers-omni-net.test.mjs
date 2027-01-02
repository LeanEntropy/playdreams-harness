// The networked surface of the Omni adapter, driven ENTIRELY by recorded fixtures injected through
// ctx.fetch — no live call is ever made. The exact request, every state Google documents, the real
// price, and the clip in both forms it can arrive in. The spend-safety guarantees (what is refused
// before the network, what counts as billed, the key) are in video-providers-omni-net-spend.test.mjs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  API_BASE,
  baseCtx,
  END_IMG,
  fakeFetch,
  finished,
  jsonResponse,
  MP4,
  SECRET,
  START_IMG,
  SUFFIXED,
  USAGE,
  USAGE_USD,
  validReq,
} from "./lib/omni-net-fixtures.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng } from "./png-codec.mjs";
import * as omni from "./video-providers/omni.mjs";

const accepted = { response: () => jsonResponse(200, { id: "v1_abc", status: "in_progress" }) };
const answers = (...bodies) =>
  fakeFetch(bodies.map((b) => ({ response: () => jsonResponse(200, b) })));
const poll = (body) => omni.poll("v1_abc", baseCtx({ request: validReq(), fetch: answers(body) }));

async function bodyOf(req) {
  const fetch = fakeFetch([accepted]);
  await omni.submit(req, baseCtx({ fetch }));
  return JSON.parse(fetch.calls[0].init.body);
}

// ── submit ───────────────────────────────────────────────────────────────────

test("submit starts a stored background job and returns its number", async () => {
  const fetch = fakeFetch([accepted]);
  const out = await omni.submit(validReq(), baseCtx({ fetch }));
  assert.deepEqual(out, {
    providerJobId: "v1_abc",
    submittedAt: new Date(1_700_000_000_000).toISOString(),
    providerState: "in_progress",
  });
  const [{ url, init }] = fetch.calls;
  assert.equal(url, `${API_BASE}/interactions`);
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "error");
  assert.deepEqual(init.headers, { "x-goog-api-key": SECRET, "Content-Type": "application/json" });
  const { input, ...rest } = JSON.parse(init.body);
  assert.deepEqual(rest, {
    model: "gemini-omni-1.2-flash",
    response_format: { type: "video", aspect_ratio: "16:9", resolution: "720p", duration: "4s" },
    background: true,
    store: true,
    labels: { playdreams: "op_ab12-t-001" },
  });
  assert.deepEqual(
    input.map((p) => p.type),
    ["image", "text"],
  );
});

test("the prompt keeps the magenta suffix and asks for one shot without sound", async () => {
  const text = (await bodyOf(validReq())).input.at(-1).text;
  assert.ok(text.startsWith(`${SUFFIXED}. The image is the exact first frame.`));
  assert.match(text, /no scene cuts/);
  assert.match(text, /No dialogue, no music, no sound effects/);
});

test("start and end frames go out in that order, and the prompt says which is which", async () => {
  const { input } = await bodyOf(
    validReq({ conditioning: "start+end", conditioningImages: { start: START_IMG, end: END_IMG } }),
  );
  assert.deepEqual(
    input.map((p) => p.type),
    ["image", "image", "text"],
  );
  const sizes = input.slice(0, 2).map((p) => {
    const { width, height } = decodePng(Buffer.from(p.data, "base64"));
    return [p.mime_type, width, height];
  });
  assert.deepEqual(sizes, [
    ["image/png", 7, 4],
    ["image/png", 3, 2],
  ]);
  assert.match(input[2].text, /second image is the exact last frame/);
});

test("a cutout is laid on magenta and widened to the clip's shape; a full picture is not", async () => {
  const [frame] = (await bodyOf(validReq())).input;
  const png = decodePng(Buffer.from(frame.data, "base64"));
  assert.deepEqual([png.width, png.height], [7, 4]);
  for (let i = 0; i < png.data.length; i += 4)
    assert.deepEqual([...png.data.subarray(i, i + 4)], [255, 0, 255, 255]);
  const [full] = (await bodyOf(validReq({ conditioningImages: { start: END_IMG } }))).input;
  const same = decodePng(Buffer.from(full.data, "base64"));
  assert.deepEqual([same.width, same.height, ...same.data.subarray(0, 4)], [3, 2, 10, 20, 30, 255]);
});

// ── poll ─────────────────────────────────────────────────────────────────────

test("a job in flight has open billing", async () => {
  const fetch = answers({ id: "v1_abc", status: "in_progress" });
  const r = await omni.poll("v1_abc", baseCtx({ fetch }));
  assert.equal(fetch.calls[0].url, `${API_BASE}/interactions/v1_abc`);
  assert.equal(fetch.calls[0].init.headers["x-goog-api-key"], SECRET);
  assert.deepEqual(r, {
    state: "running",
    progress: null,
    error: null,
    billing: { status: "unknown", usd: null },
    raw: { usage: null },
  });
  assert.equal((await poll({ status: "queued" })).state, "pending");
});

test("a finished job costs what its tokens cost, and its answer never carries the clip along", async () => {
  const r = await poll(finished());
  assert.equal(r.state, "succeeded");
  assert.deepEqual(r.billing, { status: "charged", usd: USAGE_USD });
  assert.deepEqual(r.raw, { usage: USAGE });
  const silent = await poll(finished(undefined, { usage: undefined }));
  assert.deepEqual([silent.billing.status, silent.billing.usd], ["charged", null]);
  assert.match(silent.billing.note, /reserved price is booked/);
});

test("a job that was accepted and then ended badly is booked in full, with Google's reason", async () => {
  const errors = [{ code: "RESOURCE_EXHAUSTED", message: "Quota exceeded." }];
  for (const [status, state] of [
    ["failed", "failed"],
    ["incomplete", "failed"],
    ["budget_exceeded", "failed"],
    ["cancelled", "cancelled"],
  ]) {
    const r = await poll({ status, errors, usage: USAGE });
    assert.equal(r.state, state);
    assert.deepEqual(r.error, { code: "RESOURCE_EXHAUSTED", message: "Quota exceeded." });
    assert.deepEqual(r.billing, { status: "charged", usd: null });
  }
  assert.equal((await poll({ status: "failed" })).error.code, "NO_REASON");
  const none = await poll(finished(undefined, { steps: [] }));
  assert.deepEqual([none.state, none.error.code], ["failed", "NO_VIDEO"]);
  assert.deepEqual(none.billing, { status: "charged", usd: null });
});

test("a state or a video this code does not know is unknown, never failed or still running", async () => {
  for (const body of [
    { status: "requires_action" },
    { status: "requires_continuation" },
    { status: "garbled" },
    { status: "toString" },
    finished({ gcs: "x" }),
  ]) {
    const r = await poll(body);
    assert.equal(r.state, "unknown", JSON.stringify(body.status));
    assert.deepEqual(r.billing, { status: "unknown", usd: null });
  }
});

test("an answer that is no job is an error", async () => {
  for (const body of [[], null, "x", 5, {}, { status: 1 }])
    await assert.rejects(poll(body), { code: "BAD_ANSWER" });
  const html = fakeFetch([{ response: () => new Response("<html>") }]);
  await assert.rejects(omni.poll("v1_abc", baseCtx({ fetch: html })), { code: "BAD_ANSWER" });
});

// ── fetchResult ──────────────────────────────────────────────────────────────

const probe = () => ({ durationSec: 4, width: 1280, height: 720 });
const dest = () => join(makeTempDir("omni-fetch-"), "clip.mp4");

test("an inline clip lands at the caller's path with its facts", async () => {
  const path = dest();
  const meta = await omni.fetchResult(
    "v1_abc",
    path,
    baseCtx({ fetch: answers(finished()), probe }),
  );
  assert.deepEqual(readFileSync(path), MP4);
  assert.deepEqual(meta, {
    bytes: MP4.length,
    sha256: createHash("sha256").update(MP4).digest("hex"),
    mimeType: "video/mp4",
    durationSec: 4,
    width: 1280,
    height: 720,
  });
});

test("a clip given as an address is downloaded from Google's API host", async () => {
  for (const uri of [`${API_BASE}/files/f1:download?alt=media`, `${API_BASE}/files/f1`]) {
    const path = dest();
    const fetch = fakeFetch([
      { response: () => jsonResponse(200, finished({ uri })) },
      { response: () => new Response(MP4) },
    ]);
    await omni.fetchResult("v1_abc", path, baseCtx({ fetch, probe }));
    assert.equal(fetch.calls[1].url, `${API_BASE}/files/f1:download?alt=media`);
    assert.equal(fetch.calls[1].init.redirect, "error");
    assert.deepEqual(readFileSync(path), MP4);
  }
});

test("no clip is written for a job that is not finished, or for bytes that are no video", async () => {
  for (const [body, code] of [
    [{ status: "in_progress" }, "NOT_READY"],
    [{ status: "failed" }, "JOB_FAILED"],
    [{ status: "cancelled" }, "JOB_FAILED"],
    [{ status: "weird" }, "UNKNOWN_STATUS"],
    [finished({ data: Buffer.from("<html>not a video</html>").toString("base64") }), "NO_ARTIFACT"],
  ]) {
    const dir = makeTempDir("omni-none-");
    const ctx = baseCtx({ fetch: answers(body), probe });
    await assert.rejects(omni.fetchResult("v1_abc", join(dir, "x.mp4"), ctx), { code });
    assert.deepEqual(readdirSync(dir), []);
  }
});

// ── cancel ───────────────────────────────────────────────────────────────────

test("a job is not stopped: it may be charged anyway, so it is collected", async () => {
  const fetch = fakeFetch([]);
  const r = await omni.cancel("v1_abc", baseCtx({ fetch }));
  assert.equal(r.ok, false);
  assert.match(r.reason, /collected when done/);
  assert.equal(fetch.calls.length, 0);
});
