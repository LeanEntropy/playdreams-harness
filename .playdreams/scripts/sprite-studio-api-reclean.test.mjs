import assert from "node:assert/strict";
import { test } from "node:test";
import {
  callPicker as call,
  pickerCtx as ctxOf,
  makeRepo,
} from "./lib/sprite-studio-take-fixture.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { FIXTURE_NOW, writeFrameFolder } from "./sprite-studio-fixture.mjs";
import { importClip } from "./sprite-studio-import.mjs";

const NOW = FIXTURE_NOW;
const BG = [12, 34, 200, 255];
const KEY = { r: 12, g: 34, b: 200, tolerance: 5 };
const ifMatch = (rev) => ({ "if-match": String(rev) });

// Import a solid-blue-ground take (clean starts opaque), then approve it through the API so a
// re-clean has a matte approval to invalidate. Returns the rev after approval.
async function approvedTake(prefix) {
  const { repo, root } = makeRepo(prefix);
  const frames = writeFrameFolder(makeTempDir("ss-api-reclean-src-"), 4, { size: 32, ground: BG });
  importClip(root, {
    characterId: "hero",
    actionId: "walk",
    frames,
    options: { fps: 24 },
    now: NOW,
  });
  const ctx = ctxOf(root, repo);
  const before = await call(ctx, "GET", "frames/hero/walk/t-001");
  const approved = await call(
    ctx,
    "POST",
    "frames/hero/walk/t-001/approve",
    {},
    ifMatch(before.json.rev),
  );
  assert.equal(approved.status, 200);
  return { ctx, rev: approved.json.rev };
}

test("POST reclean re-keys the take, returns the count, and invalidates the matte approval", async () => {
  const { ctx, rev } = await approvedTake("ss-api-reclean-ok-");
  assert.ok(
    (await call(ctx, "GET", "frames/hero/walk/t-001")).json.matte,
    "approved before reclean",
  );

  const r = await call(ctx, "POST", "frames/hero/walk/t-001/reclean", KEY, ifMatch(rev));
  assert.equal(r.status, 200);
  assert.equal(r.json.cleanCount, 4);
  assert.ok(r.json.rev > rev, "the rev advanced");
  assert.equal(JSON.stringify(r.json).includes(ctx.root), false, "no filesystem path on the wire");

  const after = await call(ctx, "GET", "frames/hero/walk/t-001");
  assert.equal(after.json.matte, null, "the re-clean voided the matte approval");
});

test("POST reclean rejects a bad key and unexpected fields with 400 BAD_FIELD", async () => {
  const { ctx, rev } = await approvedTake("ss-api-reclean-bad-");
  const badChannel = await call(
    ctx,
    "POST",
    "frames/hero/walk/t-001/reclean",
    { ...KEY, r: 300 },
    ifMatch(rev),
  );
  assert.equal(badChannel.status, 400);
  assert.equal(badChannel.json.code, "BAD_FIELD");
  const badTol = await call(
    ctx,
    "POST",
    "frames/hero/walk/t-001/reclean",
    { ...KEY, tolerance: 150 },
    ifMatch(rev),
  );
  assert.equal(badTol.status, 400);
  const extra = await call(
    ctx,
    "POST",
    "frames/hero/walk/t-001/reclean",
    { ...KEY, keepAll: true },
    ifMatch(rev),
  );
  assert.equal(extra.status, 400);
  assert.equal(extra.json.code, "BAD_FIELD");
});

test("POST reclean with a stale If-Match is a 409 REVISION_CONFLICT", async () => {
  const { ctx, rev } = await approvedTake("ss-api-reclean-stale-");
  const r = await call(ctx, "POST", "frames/hero/walk/t-001/reclean", KEY, ifMatch(rev + 99));
  assert.equal(r.status, 409);
  assert.equal(r.json.code, "REVISION_CONFLICT");
});

const SOFT = {
  mode: "soft",
  distanceInner: 0.05,
  distanceOuter: 0.3,
  despill: true,
  componentPolicy: "all",
  minComponentPx: 0,
};

test("POST approve records each of the three verdicts, and GET matte-report returns the review", async () => {
  for (const verdict of ["keyed-accepted", "keyed-adjusted", "opaque"]) {
    const { repo, root } = makeRepo(`ss-api-verdict-${verdict}-`);
    const frames = writeFrameFolder(makeTempDir("ss-api-verdict-src-"), 4, {
      size: 32,
      ground: BG,
    });
    importClip(root, {
      characterId: "hero",
      actionId: "walk",
      frames,
      options: { fps: 24 },
      now: NOW,
    });
    const ctx = ctxOf(root, repo);
    const before = await call(ctx, "GET", "frames/hero/walk/t-001");
    const body = { verdict };
    const approved = await call(
      ctx,
      "POST",
      "frames/hero/walk/t-001/approve",
      body,
      ifMatch(before.json.rev),
    );
    assert.equal(approved.status, 200, verdict);
    assert.equal(approved.json.review.verdict, verdict);
    const view = await call(ctx, "GET", "frames/hero/walk/t-001");
    assert.equal(view.json.matte.verdict, verdict, `${verdict} passes the gate and reads back`);
    const report = await call(ctx, "GET", "frames/hero/walk/t-001/matte-report");
    assert.equal(report.status, 200);
    assert.equal(report.json.report.frameCount, 4, "the report covers every clean frame");
    assert.ok(Array.isArray(report.json.report.worstFirst));
  }
});

test("POST approve rejects an unknown verdict with 400 BAD_FIELD", async () => {
  const { ctx, rev } = await approvedTake("ss-api-verdict-bad-");
  const r = await call(
    ctx,
    "POST",
    "frames/hero/walk/t-001/approve",
    { verdict: "nope" },
    ifMatch(rev),
  );
  assert.equal(r.status, 400);
  assert.equal(r.json.code, "BAD_FIELD");
});

test("POST reclean with a soft matte re-keys the take and invalidates the approval (§5.10)", async () => {
  const { ctx, rev } = await approvedTake("ss-api-reclean-soft-");
  const r = await call(
    ctx,
    "POST",
    "frames/hero/walk/t-001/reclean",
    { ...KEY, matte: SOFT },
    ifMatch(rev),
  );
  assert.equal(r.status, 200);
  assert.equal(r.json.cleanCount, 4);
  const bad = await call(
    ctx,
    "POST",
    "frames/hero/walk/t-001/reclean",
    { ...KEY, matte: { ...SOFT, componentPolicy: "biggest" } },
    ifMatch(r.json.rev),
  );
  assert.equal(bad.status, 400);
  assert.equal(bad.json.code, "BAD_FIELD");
});

test("POST reclean on an unknown take is a 404 and a bad take id shape is declined", async () => {
  const { ctx, rev } = await approvedTake("ss-api-reclean-missing-");
  assert.equal(
    (await call(ctx, "POST", "frames/hero/walk/t-009/reclean", KEY, ifMatch(rev))).status,
    404,
  );
  assert.equal(
    (await call(ctx, "POST", "frames/hero/walk/t-1/reclean", KEY, ifMatch(rev))).status,
    404,
  );
});
