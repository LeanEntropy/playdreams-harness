import { test } from "node:test";
import assert from "node:assert/strict";
import { isCacheFresh, listedTools, reflectionSmoke, TTL_MS, resetGate } from "./gate.mjs";

test("TTL_MS is 30 minutes (the documented re-validate window)", () => {
  assert.equal(TTL_MS, 30 * 60 * 1000);
});

test("isCacheFresh: null/undefined cache is never fresh", () => {
  assert.equal(isCacheFresh(null, "1.0.0", Date.now()), false);
  assert.equal(isCacheFresh(undefined, "1.0.0", Date.now()), false);
});

test("isCacheFresh: a cache entry with no numeric ts is never fresh", () => {
  assert.equal(isCacheFresh({ version: "1.0.0" }, "1.0.0", Date.now()), false);
  assert.equal(isCacheFresh({ version: "1.0.0", ts: "not-a-number" }, "1.0.0", Date.now()), false);
});

test("isCacheFresh: within TTL and matching version -> fresh", () => {
  const now = 1_000_000;
  const cache = { version: "1.0.0", ts: now - 1000 };
  assert.equal(isCacheFresh(cache, "1.0.0", now, TTL_MS), true);
});

test("isCacheFresh: exactly at/after TTL boundary -> stale", () => {
  const now = 1_000_000;
  const cache = { version: "1.0.0", ts: now - TTL_MS };
  assert.equal(isCacheFresh(cache, "1.0.0", now, TTL_MS), false, "now - ts must be strictly < ttlMs");
});

test("isCacheFresh: version mismatch invalidates an otherwise-fresh cache", () => {
  const now = 1_000_000;
  const cache = { version: "1.0.0", ts: now - 1000 };
  assert.equal(isCacheFresh(cache, "2.0.0", now, TTL_MS), false);
});

test("isCacheFresh: currentVersion == null skips the version check (any cached version is fresh)", () => {
  const now = 1_000_000;
  const cache = { version: "whatever", ts: now - 1000 };
  assert.equal(isCacheFresh(cache, null, now, TTL_MS), true);
  assert.equal(isCacheFresh(cache, undefined, now, TTL_MS), true);
});

test("resetGate clears the in-process memo without throwing", () => {
  assert.doesNotThrow(() => resetGate());
});

test("reflectionSmoke: a relay that does not list reflection-method-find is never called", async () => {
  const fetchFn = async () => ({ ok: true, json: async () => [{ name: "rql-query" }, { name: "tests-run" }] });
  assert.equal(await reflectionSmoke({ url: "http://127.0.0.1:9" }, fetchFn), false);
});

test("listedTools: an unreadable listing is null (the old probe then runs)", async () => {
  assert.equal(await listedTools({ url: "http://127.0.0.1:9" }, async () => ({ ok: false })), null);
  const ok = async () => ({ ok: true, json: async () => ({ tools: ["a"] }) });
  assert.deepEqual([...(await listedTools({ url: "http://x" }, ok))], ["a"]);
});
