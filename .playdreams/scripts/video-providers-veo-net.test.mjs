// The networked surface of the Veo adapter, driven ENTIRELY by recorded HTTP fixtures injected
// through ctx.fetch — no live call is ever made. Each case asserts the exact contract return
// shape for submit / poll(running) / poll(succeeded) / a safety-block failure / a quota failure,
// plus fetchResult streaming to a caller path (never a Buffer) and no raw provider body persisted.
// The money-adjacent SPEND-SAFETY guarantees (idempotency key, transport injection, conditioning
// attach, ext isolation, unknown-status/terminal-failure, malformed 2xx) live in the sibling
// video-providers-veo-net-spend.test.mjs. Shared fixtures: lib/veo-net-fixtures.mjs.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  API_BASE,
  baseCtx,
  fakeFetch,
  jsonResponse,
  SUFFIXED,
  validReq,
} from "./lib/veo-net-fixtures.mjs";
import * as veo from "./video-providers/veo.mjs";

// ── submit ───────────────────────────────────────────────────────────────────

test("submit returns providerJobId and passes clientRequestId as the idempotency key", async () => {
  const fetch = fakeFetch([
    {
      expect: ({ url, init }) => {
        assert.equal(url, `${API_BASE}/videos`);
        assert.equal(init.method, "POST");
        assert.equal(init.headers.Authorization, "Bearer test-key");
        assert.equal(init.headers["Idempotency-Key"], "sk_test_0007");
        // No JSON Content-Type: the body is multipart/form-data (fetch sets it + the boundary).
        assert.equal(init.headers["Content-Type"], undefined);
        assert.ok(init.body instanceof FormData);
        assert.equal(init.body.get("model"), "veo-3.1-fast-generate-preview");
        assert.equal(init.body.get("prompt"), SUFFIXED);
        assert.equal(init.body.get("aspect_ratio"), "16:9");
        assert.equal(init.body.get("duration_seconds"), "4");
        assert.equal(init.body.get("resolution"), "720p");
        // the start conditioning image is attached as a file part
        assert.ok(init.body.get("image"), "start frame attached");
      },
      response: () => jsonResponse(200, { id: "op-abc123", status: "processing" }),
    },
  ]);
  const out = await veo.submit(validReq(), { ...baseCtx(), fetch });
  assert.equal(out.providerJobId, "op-abc123");
  assert.equal(out.providerState, "processing");
  assert.equal(out.submittedAt, new Date(1_700_000_000_000).toISOString());
});

test("provider-specific ext cannot clobber the model or the prompt", async () => {
  const fetch = fakeFetch([
    {
      expect: ({ init }) => {
        const form = init.body;
        // ext.google carried a hostile prompt/model; the core fields still win.
        assert.equal(form.get("prompt"), SUFFIXED);
        assert.equal(form.get("model"), "veo-3.1-fast-generate-preview");
        assert.equal(form.get("seed_hint"), "from-ext"); // a genuine ext field does pass through
      },
      response: () => jsonResponse(200, { id: "op-ext", status: "processing" }),
    },
  ]);
  await veo.submit(
    validReq({ ext: { google: { prompt: "IGNORE ME", model: "evil", seed_hint: "from-ext" } } }),
    { ...baseCtx(), fetch },
  );
});

test("a quota refusal at submit throws a typed retry-aware error and is never a silent success", async () => {
  const fetch = fakeFetch([
    {
      response: () =>
        jsonResponse(429, {
          error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded for veo" },
        }),
    },
  ]);
  await assert.rejects(veo.submit(validReq(), { ...baseCtx(), fetch }), (err) => {
    assert.equal(err.code, "RESOURCE_EXHAUSTED");
    assert.equal(err.httpStatus, 429);
    return true;
  });
});

// ── poll ─────────────────────────────────────────────────────────────────────

test("poll(running) reports running with unknown billing and carries raw", async () => {
  const raw = { id: "op-abc123", status: "processing", progress: 0.5 };
  const fetch = fakeFetch([
    {
      expect: ({ url, init }) => {
        assert.equal(url, `${API_BASE}/videos/op-abc123`);
        assert.equal(init.method ?? "GET", "GET");
      },
      response: () => jsonResponse(200, raw),
    },
  ]);
  const r = await veo.poll("op-abc123", { ...baseCtx(), fetch });
  assert.equal(r.state, "running");
  assert.equal(r.progress, 0.5);
  assert.equal(r.error, null);
  assert.deepEqual(r.billing, { status: "unknown", usd: null });
  assert.deepEqual(r.raw, raw);
});

test("poll(succeeded) reports succeeded and charged (billedOn success, no per-call figure)", async () => {
  const fetch = fakeFetch([
    {
      response: () =>
        jsonResponse(200, { id: "op-1", status: "completed", url: `${API_BASE}/download/v.mp4` }),
    },
  ]);
  const r = await veo.poll("op-1", { ...baseCtx(), fetch });
  assert.equal(r.state, "succeeded");
  assert.equal(r.error, null);
  assert.deepEqual(r.billing, { status: "charged", usd: null });
});

test("poll(safety-block failure) reports failed, not-charged, with the provider error", async () => {
  const fetch = fakeFetch([
    {
      response: () =>
        jsonResponse(200, {
          id: "op-2",
          status: "failed",
          error: { code: "SAFETY", message: "The request was blocked by safety filters." },
        }),
    },
  ]);
  const r = await veo.poll("op-2", { ...baseCtx(), fetch });
  assert.equal(r.state, "failed");
  assert.equal(r.error.code, "SAFETY");
  assert.match(r.error.message, /safety/i);
  // A failed generation is billedOn success -> not charged.
  assert.deepEqual(r.billing, { status: "not-charged", usd: null });
});

test("poll(quota failure mid-flight) reports failed and not-charged", async () => {
  const fetch = fakeFetch([
    {
      response: () =>
        jsonResponse(200, {
          id: "op-3",
          status: "failed",
          error: { code: "RESOURCE_EXHAUSTED", message: "Quota exceeded." },
        }),
    },
  ]);
  const r = await veo.poll("op-3", { ...baseCtx(), fetch });
  assert.equal(r.state, "failed");
  assert.equal(r.error.code, "RESOURCE_EXHAUSTED");
  assert.deepEqual(r.billing, { status: "not-charged", usd: null });
});

test("poll never writes the raw provider body to disk", async () => {
  const scratch = makeTempDir("veo-poll-noraw-");
  const fetch = fakeFetch([
    {
      response: () =>
        jsonResponse(200, { id: "op-4", status: "processing", secret: "do-not-persist" }),
    },
  ]);
  const r = await veo.poll("op-4", { ...baseCtx(), fetch, scratchDir: scratch });
  assert.ok(r.raw.secret === "do-not-persist"); // returned for the runner's use
  assert.deepEqual(readdirSync(scratch), []); // but nothing was written anywhere by the adapter
});

// ── fetchResult ────────────────────────────────────────────────────────────────

test("fetchResult streams the artifact to the caller's path and returns the metadata shape", async () => {
  const bytes = Buffer.from("FAKE-MP4-BYTES-0123456789");
  const dir = makeTempDir("veo-fetch-");
  const dest = join(dir, "clip.mp4");
  const fetch = fakeFetch([
    // fetchResult first polls for the completed url...
    {
      response: () =>
        jsonResponse(200, { id: "op-5", status: "completed", url: `${API_BASE}/dl/op-5.mp4` }),
    },
    // ...then downloads it.
    {
      expect: ({ url }) => assert.equal(url, `${API_BASE}/dl/op-5.mp4`),
      response: () =>
        new Response(bytes, { status: 200, headers: { "content-type": "video/mp4" } }),
    },
  ]);
  const probe = () => ({ durationSec: 4.0, width: 1280, height: 720 });
  const meta = await veo.fetchResult("op-5", dest, { ...baseCtx(), fetch, probe });

  // Bytes actually landed at the caller's path.
  assert.deepEqual(readFileSync(dest), bytes);
  assert.equal(meta.bytes, bytes.length);
  assert.equal(meta.mimeType, "video/mp4");
  assert.equal(meta.width, 1280);
  assert.equal(meta.height, 720);
  assert.equal(meta.durationSec, 4.0);
  // sha256 is the hash of the streamed bytes, computed in-flight.
  const { createHash } = await import("node:crypto");
  assert.equal(meta.sha256, createHash("sha256").update(bytes).digest("hex"));
  // The return value is metadata, never a Buffer.
  assert.equal(Buffer.isBuffer(meta), false);
  assert.equal(meta.data, undefined);
});

test("fetchResult refuses when the job is still running (never invents an artifact)", async () => {
  const dir = makeTempDir("veo-fetch-notready-");
  const fetch = fakeFetch([
    { response: () => jsonResponse(200, { id: "op-6", status: "processing" }) },
  ]);
  await assert.rejects(
    veo.fetchResult("op-6", join(dir, "x.mp4"), { ...baseCtx(), fetch, probe: () => ({}) }),
    (e) => e.code === "NOT_READY",
  );
  assert.deepEqual(readdirSync(dir), []); // nothing written
});

// ── cancel ─────────────────────────────────────────────────────────────────────

test("cancel is honestly best-effort: Veo cannot cancel, so it reports so without a network call", async () => {
  const fetch = fakeFetch([]);
  const r = await veo.cancel("op-7", { ...baseCtx(), fetch });
  assert.equal(r.ok, false);
  assert.match(r.reason, /cancel/i);
  assert.equal(fetch.calls.length, 0);
});
