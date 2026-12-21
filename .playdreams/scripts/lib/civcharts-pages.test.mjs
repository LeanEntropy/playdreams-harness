// civcharts-client pagination and the raw-page cache, plus the store's TTL rule and fail-soft
// writes. Stubbed fetch only.
import assert from "node:assert/strict";
import * as nodeFs from "node:fs";
import { test } from "node:test";
import { civchartsGet } from "./civcharts-client.mjs";
import { resetAuthMemory } from "./civcharts-http.mjs";
import { createStore, expiryFor } from "./civcharts-store.mjs";
import { json, project, stub } from "./civcharts-testkit.mjs";

const run = (root, fetchImpl, endpoint, extra = {}) =>
  civchartsGet({ root, endpoint, osEnv: {}, fetchImpl, sleep: async () => {}, ...extra });
const path = (u) => {
  const x = new URL(u);
  return `${x.pathname}${x.search}`;
};

test("trend-games --all follows next (relative or absolute) and concatenates", async () => {
  resetAuthMemory();
  const s = stub((u) => {
    const off = new URL(u).searchParams.get("offset");
    if (!off) return json({ data: [1, 2], next: "/api/v1/trends/t1/games?offset=2" });
    if (off === "2")
      return json({ data: [3], next: "https://civcharts.com/api/v1/trends/t1/games?offset=3" });
    return json({ data: [4], next: null });
  });
  const r = await run(project(), s.fetchImpl, "trend-games", { params: { id: "t1" }, all: true });
  assert.deepEqual(r.data, [1, 2, 3, 4]);
  assert.equal(r.meta.pages, 3);
});

test("a foreign or non-API continuation link is refused and gets no key", async () => {
  resetAuthMemory();
  for (const next of ["https://evil.test/api/v1/x", "/somewhere/else"]) {
    const s = stub(() => json({ data: [1], next }));
    const r = await run(project(), s.fetchImpl, "publishers-watch", { all: true });
    assert.equal(r.meta.nextRefused, true);
    assert.equal(s.calls.length, 1);
  }
});

test("publisher --all without store follows each moreGames link while next is null", async () => {
  resetAuthMemory();
  const s = stub((u) => {
    const q = new URL(u).searchParams;
    if (!q.get("store"))
      return json({
        data: {
          id: "mini",
          name: "Mini",
          games: { android: ["a1"], ios: ["i1"] },
          moreGames: {
            android: "/api/v1/publishers/mini?store=android&offset=50",
            ios: "/api/v1/publishers/mini?store=ios&offset=50",
          },
        },
        next: null,
      });
    if (q.get("store") === "android" && q.get("offset") === "50")
      return json({
        data: { games: { android: ["a2"] } },
        next: "/api/v1/publishers/mini?store=android&offset=100",
      });
    if (q.get("store") === "android")
      return json({ data: { games: { android: ["a3"] } }, next: null });
    return json({ data: { games: { ios: ["i2"] } }, next: null });
  });
  const r = await run(project(), s.fetchImpl, "publisher", { params: { id: "mini" }, all: true });
  assert.equal(r.data.name, "Mini");
  assert.deepEqual(r.data.games, { android: ["a1", "a2", "a3"], ios: ["i1", "i2"] });
  assert.equal(r.data.moreGames, undefined);
  assert.equal(r.meta.pages, 4);
});

test("the page bound truncates; a later-page failure keeps what was merged", async () => {
  resetAuthMemory();
  let n = 0;
  const loop = stub(() => json({ data: [++n], next: `/api/v1/charts?p=${n}` }));
  const r = await run(project(), loop.fetchImpl, "charts", { all: true });
  assert.equal(r.data.length, 10);
  assert.equal(r.meta.truncated, true);
  resetAuthMemory();
  const fail = stub((_u, i) =>
    i === 1
      ? json({ data: [1], next: "/api/v1/charts?p=2" })
      : json({ error: { code: "apiOff" } }, 503),
  );
  const f = await run(project(), fail.fetchImpl, "charts", { all: true });
  assert.deepEqual(f.data, [1]);
  assert.match(f.meta.incomplete, /apiOff/);
});

test("raw-page cache: one-page then all, and all then one-page, share the first page", async () => {
  for (const order of [
    [false, true],
    [true, false],
  ]) {
    resetAuthMemory();
    const root = project();
    const s = stub((u) =>
      new URL(u).searchParams.get("p")
        ? json({ data: [2], next: null, asOf: "2026-11-25" })
        : json({ data: [1], next: "/api/v1/charts?p=2", asOf: "2026-11-25" }),
    );
    const a = await run(root, s.fetchImpl, "charts", { all: order[0] });
    const b = await run(root, s.fetchImpl, "charts", { all: order[1] });
    assert.deepEqual((order[0] ? a : b).data, [1, 2]);
    assert.deepEqual((order[0] ? b : a).data, [1]);
    assert.equal(s.calls.length, 2, "each raw page fetched once");
    await run(root, s.fetchImpl, "charts", { all: true, fresh: true });
    assert.deepEqual(
      s.calls.slice(2).map((c) => path(c.url)),
      ["/api/v1/charts", "/api/v1/charts?p=2"],
    );
  }
});

test("status is never cached; errors are never cached", async () => {
  resetAuthMemory();
  const root = project();
  const s = stub(() => json({ data: { endpoints: [] } }));
  await run(root, s.fetchImpl, "status");
  await run(root, s.fetchImpl, "status");
  assert.equal(s.calls.length, 2);
  const e = stub((_u, i) =>
    i === 1 ? json({ error: { code: "notFound" } }, 404) : json({ data: {} }),
  );
  await run(root, e.fetchImpl, "game", { params: { id: "ios:1" } }).catch(() => {});
  await run(root, e.fetchImpl, "game", { params: { id: "ios:1" } });
  assert.equal(e.calls.length, 2);
});

test("TTL from asOf: today → 05:45 UTC tomorrow; older → 30 min before 09:00 UTC, 2 h after; none → 6 h", () => {
  const at = (iso) => Date.parse(iso);
  assert.equal(expiryFor("2026-11-25", at("2026-11-25T10:00:00Z")), at("2026-11-26T05:45:00Z"));
  assert.equal(expiryFor("2026-11-24", at("2026-11-25T07:00:00Z")), at("2026-11-25T07:30:00Z"));
  assert.equal(expiryFor("2026-11-24", at("2026-11-25T12:00:00Z")), at("2026-11-25T14:00:00Z"));
  assert.equal(expiryFor(undefined, at("2026-11-25T12:00:00Z")), at("2026-11-25T18:00:00Z"));
});

test("store fail-soft: EACCES/ENOSPC on mkdir or write never throw; a corrupt page is a miss", () => {
  const url = "https://civcharts.com/api/v1/charts";
  const err = (code) => () => {
    throw Object.assign(new Error(code), { code });
  };
  const noDir = createStore({ root: "x", cacheDir: err("EACCES") });
  assert.equal(noDir.readPage(url), null);
  assert.equal(noDir.writePage(url, { data: [] }), "EACCES");
  assert.throws(() => noDir.acquireProbe(), /store unavailable/);
  noDir.setCooldown(1000, "busy");
  assert.equal(noDir.cooldown().code, "busy", "cooldown falls back to memory");
  const root = project();
  const real = createStore({ root });
  const full = createStore({
    root,
    fs: { ...nodeFs, writeFileSync: err("ENOSPC") },
  });
  assert.equal(full.writePage(url, { data: [] }), "ENOSPC");
  assert.equal(full.writeAuth("ok", "fp"), "ENOSPC");
  assert.equal(real.writePage(url, { data: [1] }), null);
  assert.deepEqual(real.readPage(url), { data: [1] });
  const corrupt = createStore({ root, fs: { ...nodeFs, readFileSync: () => "{ bad" } });
  assert.equal(corrupt.readPage(url), null);
});

test("the probe lock is exclusive and a stale one is reclaimed", () => {
  const root = project();
  let t = 1_000_000;
  const a = createStore({ root, now: () => t });
  const b = createStore({ root, now: () => t });
  assert.equal(a.acquireProbe(), true);
  assert.equal(b.acquireProbe(), false);
  t += 25_000;
  assert.equal(b.acquireProbe(), true, "stale after 20 s");
  b.releaseProbe();
  assert.equal(a.acquireProbe(), true);
});
