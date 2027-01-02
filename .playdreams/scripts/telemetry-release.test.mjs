// The collector's sync response names the newest version of another edition of the harness: a Codex
// project neither records nor announces it, and forgets one that was recorded.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { noteRelease, releaseFromResponse } from "./lib/telemetry-upload.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { readCache, UPDATE_CHECK_CACHE, updateBanner } from "./update-check.mjs";

const reply = (body) => new Response(JSON.stringify(body), { status: 200 });
const session = { installed: "1.169.0-codex.1", source: "startup", sessionId: "s", spawnRefresh: () => {} };

test("a version from the statistics server is never recorded or announced", async () => {
  const root = makeTempDir("tel-release-");
  assert.equal(await noteRelease(root, reply({ ok: true, latestVersion: "1.170.0" })), false);
  assert.deepEqual(readCache(root), {});
  assert.equal(updateBanner(root, session), null);
  assert.equal(await releaseFromResponse(new Response("<html>")), null);
});

test("one that was recorded earlier is forgotten", () => {
  const root = makeTempDir("tel-release-");
  const cache = join(root, UPDATE_CHECK_CACHE);
  mkdirSync(dirname(cache), { recursive: true });
  writeFileSync(cache, JSON.stringify({ latest: "1.170.0", latestFrom: "telemetry" }));
  assert.equal(updateBanner(root, session), null);
});
