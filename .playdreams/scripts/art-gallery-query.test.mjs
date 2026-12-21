// queryGallery / galleryFacets: pure filtering, sorting, paging and facet counts over records.
// Perf bound T: measured with
//   node --test --test-name-pattern="5,000" .playdreams/scripts/art-gallery-query.test.mjs
// with PD_GALLERY_BENCH=1 set (prints the median of 5 runs). Measured 2026-11-14 on the dev box,
// three invocations: 61.4 / 51.0 / 59.5 ms -> median 59.5 ms -> T = 3x = 180 ms.
import assert from "node:assert/strict";
import { test } from "node:test";
import { galleryFacets, queryGallery } from "./art-gallery-query.mjs";

const CTX = { gameDir: "Game", gameDirMode: "subdir" };
const PERF_T_MS = 180;

function rec(id, over = {}) {
  return {
    artId: id,
    createdAt: "2026-11-01T00:00:00.000Z",
    file: {
      path: `Game/art/${id}.png`,
      sha256: "a".repeat(64),
      kind: "image",
      mediaType: "image/png",
      w: 8,
      h: 8,
      members: null,
    },
    origin: "generated",
    actor: { type: "agent", name: "jen" },
    generator: { model: "gpt-image-2" },
    prompt: { user: "a red dragon", sent: "SECRET-SENT-PROMPT" },
    cost: { estUsd: 0.04, actualUsd: null },
    supersededBy: null,
    label: null,
    ...over,
  };
}

const ids = (r) => r.items.map((i) => i.artId);

const SET = [
  rec("a1", { createdAt: "2026-11-03T00:00:00.000Z" }),
  rec("a2", {
    file: { ...rec("x").file, path: ".playdreams/var/jen/sprite-studio/x/a2.png" },
    origin: "rendered",
    actor: { type: "human", name: "studio-ui" },
    generator: { model: "blender" },
    createdAt: "2026-11-02T00:00:00.000Z",
  }),
  rec("a3", {
    file: { ...rec("x").file, path: "art/marketing/a3.mp4", kind: "video", mediaType: "video/mp4" },
    origin: "imported",
    generator: null,
    label: "Hero Banner",
    createdAt: "2026-11-01T00:00:00.000Z",
  }),
  rec("a4", {
    file: { ...rec("x").file, path: "concepts/a4.png" },
    prompt: { user: "Blue Knight portrait" },
    createdAt: "2026-10-01T00:00:00.000Z",
  }),
];

test("each filter alone narrows to matching items only", () => {
  const each = (q, pred) => {
    const r = queryGallery(SET, CTX, q);
    assert.ok(r.items.length > 0, JSON.stringify(q));
    for (const it of r.items) assert.ok(pred(it), `${JSON.stringify(q)} -> ${it.artId}`);
    assert.equal(r.total, r.items.length);
    return ids(r);
  };
  assert.deepEqual(
    each({ location: "build" }, (i) => i.location === "build"),
    ["a1"],
  );
  assert.deepEqual(
    each({ location: "studio" }, (i) => i.location === "studio"),
    ["a2"],
  );
  assert.deepEqual(
    each({ inBuild: true }, (i) => i.inBuild),
    ["a1"],
  );
  assert.deepEqual(
    each({ inBuild: false }, (i) => !i.inBuild),
    ["a2", "a3", "a4"],
  );
  assert.deepEqual(
    each({ kind: "video" }, (i) => i.kind === "video"),
    ["a3"],
  );
  assert.deepEqual(
    each({ origin: "rendered" }, (i) => i.origin === "rendered"),
    ["a2"],
  );
  assert.deepEqual(
    each({ actor: "human:studio-ui" }, (i) => i.actor === "human:studio-ui"),
    ["a2"],
  );
  assert.deepEqual(
    each({ model: "blender" }, (i) => i.model === "blender"),
    ["a2"],
  );
  assert.deepEqual(
    each(
      { from: "2026-11-01", to: "2026-11-02T12:00:00Z", tz: "UTC" },
      (i) => i.createdAt >= "2026-11-01",
    ),
    ["a2", "a3"],
  );
  assert.deepEqual(
    each({ text: "hero" }, () => true),
    ["a3"],
  ); // label
  assert.deepEqual(
    each({ text: "BLUE KNIGHT" }, () => true),
    ["a4"],
  ); // prompt.user
  assert.deepEqual(
    each({ text: "sprite-studio" }, () => true),
    ["a2"],
  ); // path
});

test("newest first, ties broken by path; items carry no prompt text", () => {
  const recs = [
    rec("b2", { file: { ...rec("x").file, path: "Game/z.png" } }),
    rec("b1", { file: { ...rec("x").file, path: "Game/a.png" } }),
    rec("b3", { createdAt: "2026-12-01T00:00:00.000Z" }),
  ];
  const r = queryGallery(recs, CTX, {});
  assert.deepEqual(ids(r), ["b3", "b1", "b2"]);
  const blob = JSON.stringify(r);
  assert.equal(blob.includes("red dragon"), false);
  assert.equal(blob.includes("SECRET-SENT-PROMPT"), false);
  for (const it of r.items) assert.equal("prompt" in it, false);
  const it = r.items[0];
  assert.equal(it.actor, "agent:jen");
  assert.equal(it.costUsd, 0.04);
  assert.equal(it.missing, false);
  assert.equal(it.changed, false);
  assert.equal(it.supersededBy, null);
});

test("limit clamps to 1..200 and offset pages", () => {
  const many = Array.from({ length: 250 }, (_, i) => rec(`c${String(i).padStart(3, "0")}`));
  assert.equal(queryGallery(many, CTX, { limit: 1000 }).items.length, 200);
  assert.equal(queryGallery(many, CTX, { limit: 0 }).items.length, 1);
  assert.equal(queryGallery(many, CTX, {}).items.length, 60);
  const page = queryGallery(many, CTX, { offset: 240, limit: 50 });
  assert.equal(page.total, 250);
  assert.equal(page.items.length, 10);
});

test("versions current hides a superseded record; all shows it with supersededBy", () => {
  const recs = [rec("old", { supersededBy: "new" }), rec("new")];
  assert.deepEqual(ids(queryGallery(recs, CTX, {})), ["new"]);
  const all = queryGallery(recs, CTX, { versions: "all" });
  assert.equal(all.total, 2);
  assert.equal(all.items.find((i) => i.artId === "old").supersededBy, "new");
});

test("an item whose scan-cache sha differs from the record is changed; a missing path is missing", () => {
  const recs = [rec("d1"), rec("d2"), rec("d3")];
  const ctx = {
    ...CTX,
    scanCache: {
      files: {
        "Game/art/d1.png": { size: 1, mtimeMs: 1, sha256: "b".repeat(64) },
        "Game/art/d2.png": { size: 1, mtimeMs: 1, sha256: "a".repeat(64) },
      },
    },
    missing: (rel) => rel === "Game/art/d3.png",
  };
  const by = Object.fromEntries(queryGallery(recs, ctx, {}).items.map((i) => [i.artId, i]));
  assert.equal(by.d1.changed, true);
  assert.equal(by.d2.changed, false);
  assert.equal(by.d3.changed, false);
  assert.equal(by.d3.missing, true);
  assert.equal(by.d1.missing, false);
});

test("an excluded record (e.g. under .worktrees/) is hidden unless asked for by location", () => {
  const wt = rec("w1", { file: { ...rec("x").file, path: ".worktrees/x/docs/w1.png" } });
  assert.ok(!ids(queryGallery([...SET, wt], CTX, {})).includes("w1"));
  assert.deepEqual(ids(queryGallery([...SET, wt], CTX, { location: "excluded" })), ["w1"]);
});

test("galleryFacets counts current records per location, kind, origin, actor and model", () => {
  const f = galleryFacets([...SET, rec("gone", { supersededBy: "a1" })], CTX);
  assert.deepEqual(f.location, { build: 1, studio: 1, marketing: 1, wip: 1 });
  assert.deepEqual(f.kind, { image: 3, video: 1 });
  assert.equal(f.origin.generated, 2);
  assert.equal(f.actor["agent:jen"], 3);
  assert.equal(f.model["gpt-image-2"], 2);
});

test("5,000 records: queryGallery + galleryFacets stay under the measured bound", () => {
  const recs = new Map();
  for (let i = 0; i < 5000; i++) {
    const id = `p${i}`;
    recs.set(
      id,
      rec(id, {
        createdAt: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
        file: {
          ...rec("x").file,
          path: `${["Game", "concepts", "art/marketing"][i % 3]}/${id}.png`,
        },
        origin: ["generated", "imported", "rendered"][i % 3],
        supersededBy: i % 10 === 0 ? `p${i + 1}` : null,
        label: i % 7 === 0 ? `dragon ${i}` : null,
      }),
    );
  }
  const runs = [];
  for (let k = 0; k < 5; k++) {
    const t0 = performance.now();
    queryGallery(recs, CTX, { text: "dragon", limit: 200 });
    queryGallery(recs, CTX, { location: "build", sort: "newest" });
    galleryFacets(recs, CTX);
    runs.push(performance.now() - t0);
  }
  runs.sort((a, b) => a - b);
  const median = runs[2];
  if (process.env.PD_GALLERY_BENCH) console.log(`gallery bench median ${median.toFixed(1)}ms`);
  assert.ok(median < PERF_T_MS, `median ${median.toFixed(1)}ms >= ${PERF_T_MS}ms`);
  assert.equal(queryGallery(recs, CTX, {}).total, 4500);
});

// Fix 4 (plan 2026-12-13 gallery flood): untracked + unsourced + unstarred = the Agent output bucket.
test("agent output leaves All and every category but No source, for its own chip", () => {
  const at = (id, path) => rec(id, { file: { ...rec("x").file, path } });
  const recs = [at("u1", "concepts/u1.png"), at("u2", "concepts/u2.png"), at("t3", "Game/t3.png")];
  const untracked = new Set(["concepts/u1.png", "concepts/u2.png"]); // u2 has a generated source
  const noSource = new Set(["u1", "t3"]);
  const starred = new Set();
  const stars = { has: (r) => starred.has(r.artId) };
  const sources = { missing: (r) => noSource.has(r.artId) };
  const categories = { of: () => ({ inGame: false, marketing: false }) };
  const agentOutput = (r) => untracked.has(r.file.path) && sources.missing(r) && !stars.has(r);
  const ctx = { ...CTX, stars, sources, categories, agentOutput };
  assert.equal(queryGallery(recs, ctx, { category: "" }).total, 2);
  assert.deepEqual(ids(queryGallery(recs, ctx, { category: "agent" })), ["u1"]);
  const f = galleryFacets(recs, ctx, {}).category;
  assert.deepEqual({ all: f.all, agent: f.agent }, { all: 2, agent: 1 });
  assert.equal(f.nosource, 2, "No source still counts both unsourced records");
  starred.add("u1");
  assert.equal(queryGallery(recs, ctx, { category: "" }).total, 3, "a star moves it back to All");
  assert.equal(queryGallery(recs, ctx, { category: "agent" }).total, 0);
});
