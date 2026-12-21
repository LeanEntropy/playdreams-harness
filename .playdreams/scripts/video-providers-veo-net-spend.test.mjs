// The money-adjacent spend-safety guarantees of the Veo adapter — the guards that keep a paid call
// from ever being mis-shaped, un-idempotent, unconditioned, sent on an unintended transport, or
// silently accepted with no reconcilable handle. Driven entirely by injected fixtures; no live call.
// Contract-shape cases live in the sibling video-providers-veo-net.test.mjs.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  API_BASE,
  baseCtx,
  END_IMG,
  fakeFetch,
  jsonResponse,
  START_IMG,
  validReq,
} from "./lib/veo-net-fixtures.mjs";
import * as veo from "./video-providers/veo.mjs";

// ── finding 1: clientRequestId (the idempotency key) is required before any spend ───────────────

test("submit refuses a missing/empty/non-string clientRequestId before any network (no spend)", async () => {
  for (const bad of [undefined, "", null, 123, {}]) {
    const fetch = fakeFetch([]); // any call throws "unexpected fetch"
    await assert.rejects(
      veo.submit(validReq({ clientRequestId: bad }), { ...baseCtx(), fetch }),
      (e) => e.code === "MISSING_CLIENT_REQUEST_ID",
    );
    assert.equal(fetch.calls.length, 0);
  }
});

// ── finding 4: the transport is injected, never ambient ─────────────────────────────────────────

test("submit with no ctx.fetch throws NO_TRANSPORT and never reaches the network", async () => {
  // A valid request with a key but no injected fetch must NOT fall through to a global transport.
  await assert.rejects(
    veo.submit(validReq(), { apiKey: "test-key", apiBase: API_BASE }),
    (e) => e.code === "NO_TRANSPORT",
  );
});

test("poll with no ctx.fetch throws NO_TRANSPORT", async () => {
  await assert.rejects(
    veo.poll("op-x", { apiKey: "test-key", apiBase: API_BASE }),
    (e) => e.code === "NO_TRANSPORT",
  );
});

// ── finding 2: conditioning images are actually attached to the paid payload ────────────────────

test("the start conditioning image is attached (image), with no end frame", async () => {
  const fetch = fakeFetch([
    {
      expect: ({ init }) => {
        const form = init.body;
        const img = form.get("image");
        assert.ok(img, "start frame attached as `image`");
        assert.equal(img.size, readFileSync(START_IMG).length); // the real bytes, not a placeholder
        assert.equal(form.get("last_frame"), null); // start mode has no end frame
      },
      response: () => jsonResponse(200, { id: "op-c1", status: "processing" }),
    },
  ]);
  await veo.submit(validReq(), { ...baseCtx(), fetch });
});

test("start+end conditioning attaches BOTH the start (image) and end (last_frame) frames", async () => {
  const fetch = fakeFetch([
    {
      expect: ({ init }) => {
        const form = init.body;
        assert.equal(form.get("image").size, readFileSync(START_IMG).length);
        assert.equal(form.get("last_frame").size, readFileSync(END_IMG).length);
      },
      response: () => jsonResponse(200, { id: "op-c2", status: "processing" }),
    },
  ]);
  await veo.submit(
    validReq({ conditioning: "start+end", conditioningImages: { start: START_IMG, end: END_IMG } }),
    { ...baseCtx(), fetch },
  );
});

test("an unreadable conditioning image fails before any network call (no spend)", async () => {
  const fetch = fakeFetch([]);
  await assert.rejects(
    veo.submit(
      validReq({ conditioningImages: { start: join(makeTempDir("veo-missing-"), "nope.png") } }),
      {
        ...baseCtx(),
        fetch,
      },
    ),
    (e) => e.code === "CONDITIONING_UNREADABLE",
  );
  assert.equal(fetch.calls.length, 0);
});

// ── finding 6: ext cannot set common wire keys; negativePrompt is explicit ───────────────────────

test("ext.google cannot override the reserved wire keys (dims, model, prompt, negative_prompt)", async () => {
  const fetch = fakeFetch([
    {
      expect: ({ init }) => {
        const form = init.body;
        assert.equal(form.get("model"), "veo-3.1-fast-generate-preview");
        assert.equal(form.get("aspect_ratio"), "16:9");
        assert.equal(form.get("duration_seconds"), "4");
        assert.equal(form.get("resolution"), "720p");
        // no common negativePrompt on the request, and ext cannot supply one.
        assert.equal(form.get("negative_prompt"), null);
      },
      response: () => jsonResponse(200, { id: "op-ext2", status: "processing" }),
    },
  ]);
  await veo.submit(
    validReq({
      ext: {
        google: {
          negative_prompt: "ext-neg",
          model: "evil",
          aspect_ratio: "1:1",
          duration_seconds: 99,
          resolution: "4k",
          image: "evil.png",
        },
      },
    }),
    { ...baseCtx(), fetch },
  );
});

test("negativePrompt is serialized from the common field; empty is ignored and ext cannot fill it", async () => {
  // an explicit non-empty negative prompt is sent
  let fetch = fakeFetch([
    {
      expect: ({ init }) => assert.equal(init.body.get("negative_prompt"), "no blur"),
      response: () => jsonResponse(200, { id: "op-n1", status: "processing" }),
    },
  ]);
  await veo.submit(
    validReq({ negativePrompt: "no blur", ext: { google: { negative_prompt: "ext-neg" } } }),
    { ...baseCtx(), fetch },
  );
  // an EMPTY negative prompt sends nothing — and ext's value is not substituted.
  fetch = fakeFetch([
    {
      expect: ({ init }) => assert.equal(init.body.get("negative_prompt"), null),
      response: () => jsonResponse(200, { id: "op-n2", status: "processing" }),
    },
  ]);
  await veo.submit(
    validReq({ negativePrompt: "", ext: { google: { negative_prompt: "ext-neg" } } }),
    { ...baseCtx(), fetch },
  );
});

// ── finding 7: a malformed 2xx submit is an unknown-billing outcome, never a silent undefined id ─

test("a 2xx submit with no job id is an UNKNOWN_BILLING error, never providerJobId: undefined", async () => {
  const fetch = fakeFetch([
    { response: () => jsonResponse(200, { status: "processing" }) }, // accepted, but no id
  ]);
  await assert.rejects(
    veo.submit(validReq(), { ...baseCtx(), fetch }),
    (e) => e.code === "UNKNOWN_BILLING" && e.httpStatus === 200,
  );
});

// ── finding 5: unknown provider status and terminal failure are DISTINCT from pending/NOT_READY ──

test("poll maps an unrecognized provider status to a distinct 'unknown' state, not pending", async () => {
  const fetch = fakeFetch([
    { response: () => jsonResponse(200, { id: "op-u", status: "garbled_state" }) },
  ]);
  const r = await veo.poll("op-u", { ...baseCtx(), fetch });
  assert.equal(r.state, "unknown");
  assert.notEqual(r.state, "pending");
});

test("fetchResult reports a failed/cancelled job as a terminal failure, not NOT_READY", async () => {
  for (const status of ["failed", "cancelled"]) {
    const dir = makeTempDir(`veo-fetch-${status}-`);
    const fetch = fakeFetch([
      {
        response: () =>
          jsonResponse(200, { id: "op-f", status, error: { code: "SAFETY", message: "blocked" } }),
      },
    ]);
    await assert.rejects(
      veo.fetchResult("op-f", join(dir, "x.mp4"), { ...baseCtx(), fetch, probe: () => ({}) }),
      (e) => e.code === "JOB_FAILED",
    );
    assert.deepEqual(readdirSync(dir), []); // nothing written
  }
});

test("fetchResult reports an unknown-state job distinctly, not NOT_READY", async () => {
  const dir = makeTempDir("veo-fetch-unknown-");
  const fetch = fakeFetch([
    { response: () => jsonResponse(200, { id: "op-w", status: "weird_state" }) },
  ]);
  await assert.rejects(
    veo.fetchResult("op-w", join(dir, "x.mp4"), { ...baseCtx(), fetch, probe: () => ({}) }),
    (e) => e.code === "UNKNOWN_STATUS",
  );
  assert.deepEqual(readdirSync(dir), []);
});
