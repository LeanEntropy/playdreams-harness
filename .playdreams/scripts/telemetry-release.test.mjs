// Plan 1.4: the collector's sync response carries the current release; telemetry-sync records it
// in the update-check cache, so the next session prints the [update] line once with no token.
import assert from "node:assert/strict";
import { test } from "node:test";
import { noteRelease, releaseFromResponse } from "./lib/telemetry-upload.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { readCache, recordLatest, updateBanner } from "./update-check.mjs";

const reply = (body) => new Response(JSON.stringify(body), { status: 200 });
const noRefresh = () => {};

test("a sync response with a newer version -> the next session prints the update line once", async () => {
  const root = makeTempDir("tel-release-");
  assert.equal(await noteRelease(root, reply({ ok: true, latestVersion: "1.170.0" })), true);
  assert.equal(readCache(root).latest, "1.170.0");
  assert.equal(readCache(root).latestFrom, "telemetry");
  const now = Date.now();
  // a fresh checkedAt is NOT written, so the cache still looks stale to the GitHub refresher
  assert.equal(readCache(root).checkedAt, undefined);
  const s = { installed: "1.167.0", source: "startup", now, spawnRefresh: noRefresh };
  const line = updateBanner(root, { ...s, sessionId: "sess-1" });
  assert.match(line, /v1\.170\.0 \(you have v1\.167\.0\)/);
  assert.equal(updateBanner(root, { ...s, sessionId: "sess-1" }), null, "once per session");
});

test("the cache only moves forward and ignores junk; old collectors send nothing", async () => {
  const root = makeTempDir("tel-release-");
  assert.equal(recordLatest(root, "1.170.0"), true);
  assert.equal(recordLatest(root, "1.169.9"), false);
  assert.equal(recordLatest(root, "1.170.0"), false);
  assert.equal(recordLatest(root, "not-a-version"), false);
  assert.equal(readCache(root).latest, "1.170.0");
  assert.equal(await noteRelease(root, reply({ ok: true })), false, "pre-1.4 collector");
  assert.equal(await releaseFromResponse(new Response("<html>")), null);
  assert.equal(await releaseFromResponse(reply({ latestVersion: 5 })), null);
});
