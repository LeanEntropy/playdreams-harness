// The pure index fold (plan 2026-11-18 §8): the default version, removals, reported needs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultVersion, foldIndex, foldIndexDetailed } from "./art-index.mjs";
import { pathKey } from "./art-registry.mjs";
import { S, world, wt } from "./lib/art-index-testkit.mjs";

test("defaultVersion: primary wins; else the oldest current copy, ties by sha256", () => {
  const v = (sha256, oldestMtimeMs) => ({ sha256, oldestMtimeMs });
  assert.equal(defaultVersion({ current: { sha256: "c" }, versions: [v("a", 1)] }), "c");
  assert.equal(defaultVersion({ current: null, versions: [v("b", 5), v("a", 9), v("c", 2)] }), "c");
  assert.equal(defaultVersion({ current: null, versions: [v("b", 2), v("a", 2)] }), "a");
});

test("staggered discovery: any census order converges on the same default; mtimes decide", () => {
  const cos = [wt(1, "c-1"), wt(2, "c-2"), wt(3, "c-3")];
  const copies = [
    ["X", 2000],
    ["X", 1000],
    ["Y", 1500],
  ];
  const linked = cos.map((co, i) => ({
    co,
    files: { "art/n.png": copies[i] },
    head: {},
    base: "c-b",
    baseTree: {},
  }));
  const answers = Object.fromEntries(cos.map((c) => [c.id, { "art/n.png": false }]));
  const perms = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
  const finals = new Set();
  for (const p of perms) {
    const seen = new Set();
    for (const i of p) {
      seen.add(i);
      const ls = linked.map((l, j) => ({
        ...l,
        complete: seen.has(j),
        files: seen.has(j) ? l.files : {},
      }));
      const idx = foldIndex(world({ canon: {}, linked: ls, ignored: answers }));
      if (seen.size === 3) finals.add(JSON.stringify(idx));
    }
  }
  assert.equal(finals.size, 1);
  const idx = JSON.parse([...finals][0]);
  assert.equal(idx.assets[pathKey("art/n.png")].default, S("X"));
  const later = foldIndex(
    world({
      canon: {},
      linked: [
        ...linked,
        {
          co: wt(4, "c-4"),
          files: { "art/n.png": ["Z", 3000] },
          head: {},
          base: "c-b",
          baseTree: {},
        },
      ],
      ignored: { ...answers, [wt(4).id]: { "art/n.png": false } },
    }),
  );
  assert.equal(
    later.assets[pathKey("art/n.png")].default,
    S("X"),
    "a newer version never displaces",
  );
  const older = foldIndex(
    world({
      canon: {},
      linked: [
        ...linked,
        {
          co: wt(5, "c-5"),
          files: { "art/n.png": ["W", 500] },
          head: {},
          base: "c-b",
          baseTree: {},
        },
      ],
      ignored: { ...answers, [wt(5).id]: { "art/n.png": false } },
    }),
  );
  assert.equal(older.assets[pathKey("art/n.png")].default, S("W"), "older content arriving does");
});

test("a removed checkout drops its versions; one also held elsewhere survives", () => {
  const [w1, w2] = [wt(1, "c-1"), wt(2, "c-2")];
  const base = { head: { "art/p.png": "c" }, base: "c-b", baseTree: { "art/p.png": "c" } };
  const both = world({
    canon: { "art/p.png": ["c"], "art/q.png": ["q"] },
    linked: [
      { co: w1, files: { "art/p.png": ["x"], "art/q.png": ["q"] }, ...base },
      {
        co: w2,
        files: { "art/p.png": ["x"], "art/q.png": ["q2"] },
        ...base,
        head: { ...base.head, "art/q.png": "q" },
        baseTree: { ...base.baseTree, "art/q.png": "q" },
      },
    ],
  });
  assert.equal(Object.keys(foldIndex(both).assets).length, 2);
  const gone = { ...both, checkouts: both.checkouts.filter((c) => c.id !== w2.id) };
  const idx = foldIndex(gone);
  assert.deepEqual(Object.keys(idx.assets), [pathKey("art/p.png")]);
  assert.deepEqual(idx.assets[pathKey("art/p.png")].versions[0].checkouts, [w1.id]);
});

test("missing facts are reported, never guessed; an incomplete census withholds deletions", () => {
  const w = wt(1, "c-w");
  const input = world({
    canon: { "art/p.png": ["c"], "art/d.png": ["d"] },
    linked: [
      {
        co: w,
        files: { "art/p.png": ["x"] },
        head: { "art/p.png": "c", "art/d.png": "d" },
        base: "c-b",
        baseTree: {},
        complete: false,
      },
    ],
  });
  input.gitFacts.ids = new Map();
  const { index, needs } = foldIndexDetailed(input);
  assert.equal(index.complete, false);
  assert.equal(index.assets[pathKey("art/d.png")], undefined, "no deletion from a partial census");
  assert.deepEqual(needs.ids, [{ id: w.id, root: w.root, rels: ["art/p.png"] }]);
  input.gitFacts.graph = null;
  assert.deepEqual(foldIndexDetailed(input).needs.graph, {
    canonicalHead: "c-canon",
    heads: ["c-w"],
  });
});
