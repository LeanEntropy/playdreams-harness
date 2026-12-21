import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../lib/test-tmp.mjs";
import {
  CALL_TTL_MS,
  callKey,
  hostedDir,
  readCall,
  readToolsCache,
  writeCall,
  writeToolsCache,
} from "./hosted-cache.mjs";

const DAY = 24 * 3600 * 1000;
const T0 = Date.parse("2026-11-15T00:00:00Z");
const rel = (root, p) => relative(root, p).replaceAll("\\", "/");

test("the hosted cache lives under .playdreams/var/cache/hosted/<group>/", () => {
  const root = makeTempDir("pd-hc-");
  assert.equal(rel(root, hostedDir(root, "gdk")), ".playdreams/var/cache/hosted/gdk");
  writeToolsCache(root, "gdk", { fetchedAt: "x", harnessVersion: "1.0.0", tools: [{ name: "a" }] });
  assert.deepEqual(readToolsCache(root, "gdk"), {
    fetchedAt: "x",
    harnessVersion: "1.0.0",
    tools: [{ name: "a" }],
  });
  assert.ok(existsSync(join(hostedDir(root, "gdk"), "tools.json")));
  // Replaced atomically: no temp file is left beside it.
  assert.deepEqual(readdirSync(hostedDir(root, "gdk")), ["tools.json"]);
  assert.equal(readToolsCache(root, "assets"), null);
});

test("callKey is a sha256 of the canonical call, key order ignored", () => {
  const a = callKey("gdk", "get_genre_details", { genre_id: "x", lim: 1 });
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(a, callKey("gdk", "get_genre_details", { lim: 1, genre_id: "x" }));
  assert.notEqual(a, callKey("gdk", "get_genre_details", { genre_id: "y", lim: 1 }));
});

test("a cached call is served within 7 days and dropped after", () => {
  const root = makeTempDir("pd-hc-");
  const key = callKey("gdk", "t", {});
  const result = { content: [{ type: "text", text: "hello" }] };
  writeCall(root, "gdk", key, result, { now: T0 });
  const file = join(hostedDir(root, "gdk"), "calls", `${key}.json`);
  assert.ok(existsSync(file));
  assert.deepEqual(readCall(root, "gdk", key, { now: T0 + 6 * DAY }), {
    fetchedAt: new Date(T0).toISOString(),
    result,
  });
  assert.equal(readCall(root, "gdk", key, { now: T0 + CALL_TTL_MS + 1 }), null);
  assert.ok(!existsSync(file), "an expired entry is removed");
});

test("the call cache evicts least recently used entries past the byte cap", () => {
  const root = makeTempDir("pd-hc-");
  const big = (n) => ({ content: [{ type: "text", text: "x".repeat(n) }] });
  const [k1, k2, k3] = ["a", "b", "c"].map((s) => callKey("gdk", s, {}));
  writeCall(root, "gdk", k1, big(400), { now: T0, maxBytes: 1100 });
  writeCall(root, "gdk", k2, big(400), { now: T0 + 1000, maxBytes: 1100 });
  // Reading k1 makes it the most recently used, so k2 is the one evicted.
  assert.ok(readCall(root, "gdk", k1, { now: T0 + 2000 }));
  writeCall(root, "gdk", k3, big(400), { now: T0 + 3000, maxBytes: 1100 });
  const left = readdirSync(join(hostedDir(root, "gdk"), "calls")).sort();
  assert.deepEqual(left, [`${k1}.json`, `${k3}.json`].sort());
});

test("a corrupt cache file reads as a miss, never a throw", () => {
  const root = makeTempDir("pd-hc-");
  const key = callKey("gdk", "t", {});
  writeCall(root, "gdk", key, { content: [] }, { now: T0 });
  const file = join(hostedDir(root, "gdk"), "calls", `${key}.json`);
  assert.ok(readFileSync(file, "utf8").length > 0);
  writeFileSync(file, "{nope");
  assert.equal(readCall(root, "gdk", key, { now: T0 }), null);
  writeFileSync(join(hostedDir(root, "gdk"), "tools.json"), "[");
  assert.equal(readToolsCache(root, "gdk"), null);
});
