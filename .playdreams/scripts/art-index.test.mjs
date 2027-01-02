// The pure index fold (plan 2026-11-18 §7): classification rows, grouping, moves.
import assert from "node:assert/strict";
import { test } from "node:test";
import { classify, classifyDetail, foldIndex } from "./art-index.mjs";
import { pathKey } from "./art-registry.mjs";
import { after, G, S, world, wt } from "./lib/art-index-testkit.mjs";

test("§7 rows: same, work, behind, merged-then-moved-on, committed work, ignored, unclassified", () => {
  const rows = [
    [{ C: "a", V: "a" }, "same"],
    [{ C: null, V: null }, "same"],
    [{ C: "c", V: "v", g: "x", h: "y", hasBase: true }, "work"],
    [{ C: "c", V: "v", g: "x", h: "x", b: "x", hasBase: true }, "behind"],
    [{ C: "c", V: "v", g: "x", h: "x", b: ["q", "x"], hasBase: true }, "behind"],
    [{ C: "c", V: "v", g: "x", h: "x", b: "o", after: after(["x"]), hasBase: true }, "behind"],
    [
      { C: "c", V: null, g: null, h: null, b: "o", after: after([], true), hasBase: true },
      "behind",
    ],
    [{ C: "c", V: "v", g: "x", h: "x", b: "o", after: after(["z"]), hasBase: true }, "work"],
    [{ C: null, V: "v", g: "x", h: null, ignored: true, hasBase: true }, "dropped"],
    [{ C: null, V: "v", g: "x", h: null, ignored: false, hasBase: true }, "work"],
    [{ C: "c", V: "v", g: "x", h: "x", b: "o", hasBase: false }, "unclassified"],
    [{ C: "c", V: "v", g: undefined, h: "x", hasBase: true }, "unclassified"],
  ];
  for (const [facts, want] of rows) assert.equal(classify(facts), want, JSON.stringify(facts));
  assert.equal(classifyDetail(rows[2][0]).committed, false);
  assert.equal(classifyDetail(rows[7][0]).committed, true);
  assert.deepEqual(
    classifyDetail({ C: "c", V: "v", g: "x", h: "x", b: "o", hasBase: true }).missing,
    ["after"],
  );
});

test("an uncommitted restore of older content stays work while another checkout sits far behind", () => {
  const w1 = wt(1, "c-w1");
  const w2 = wt(2, "c-old");
  const idx = foldIndex(
    world({
      canon: { "art/p.png": ["v2"] },
      linked: [
        {
          co: w1,
          files: { "art/p.png": ["v1"] },
          head: { "art/p.png": "v2" },
          base: "c-b1",
          baseTree: { "art/p.png": "v2" },
        },
        {
          co: w2,
          files: { "art/p.png": ["v1"] },
          head: { "art/p.png": "v1" },
          base: "c-old",
          baseTree: { "art/p.png": "v1" },
        },
      ],
    }),
  );
  const a = idx.assets[pathKey("art/p.png")];
  assert.deepEqual(
    a.versions.map((v) => [v.sha256, v.checkouts, v.committed, v.kind]),
    [[S("v1"), [w1.id], false, "modified"]],
  );
  assert.equal(a.default, S("v2"));
});

test("squash-merged then superseded, and squash-deleted then re-added, are behind", () => {
  const w = wt(1, "c-w");
  const squashed = world({
    canon: { "art/p.png": ["v3"] },
    linked: [
      {
        co: w,
        files: { "art/p.png": ["v2"] },
        head: { "art/p.png": "v2" },
        base: "c-b",
        baseTree: { "art/p.png": "v1" },
        after: ["c-sq", "c-v3"],
      },
    ],
    changes: new Map([
      [
        pathKey("art/p.png"),
        [
          { commit: "c-sq", gitId: G("v2") },
          { commit: "c-v3", gitId: G("v3") },
        ],
      ],
    ]),
  });
  assert.deepEqual(foldIndex(squashed).assets, {});
  const readded = world({
    canon: { "art/p.png": ["v4"] },
    linked: [
      {
        co: w,
        files: {},
        head: {},
        base: "c-b",
        baseTree: { "art/p.png": "v1" },
        after: ["c-sq", "c-v4"],
      },
    ],
    changes: new Map([
      [
        pathKey("art/p.png"),
        [
          { commit: "c-sq", gitId: null },
          { commit: "c-v4", gitId: G("v4") },
        ],
      ],
    ]),
  });
  assert.deepEqual(foldIndex(readded).assets, {});
  // Without the squash, the committed change is work, and over-cap history falls back to trees.
  const own = world({
    canon: { "art/p.png": ["v1"] },
    linked: [
      {
        co: w,
        files: { "art/p.png": ["v2"] },
        head: { "art/p.png": "v2" },
        base: "c-b",
        baseTree: { "art/p.png": "v1" },
      },
    ],
  });
  const v = foldIndex(own).assets[pathKey("art/p.png")].versions[0];
  assert.deepEqual([v.committed, v.kind], [true, "modified"]);
});

test("identical versions across checkouts group to one; merged changes fold into current", () => {
  const [w1, w2, w3] = [wt(1, "c-1"), wt(2, "c-2"), wt(3, "c-3")];
  const same = { head: { "art/p.png": "c" }, base: "c-b", baseTree: { "art/p.png": "c" } };
  const idx = foldIndex(
    world({
      canon: { "art/p.png": ["c"] },
      linked: [
        { co: w1, files: { "art/p.png": ["x", 30] }, ...same },
        { co: w2, files: { "art/p.png": ["x", 20] }, ...same },
        { co: w3, files: { "art/p.png": ["c"] }, ...same }, // merged: equals canonical
      ],
    }),
  );
  const a = idx.assets[pathKey("art/p.png")];
  assert.equal(a.versions.length, 1);
  assert.deepEqual(a.versions[0].checkouts, [w1.id, w2.id]);
  assert.equal(a.versions[0].oldestMtimeMs, 20);
  assert.equal(a.pathId.length, 26);
  assert.deepEqual(idx.counts, { inProgress: 1, multiVersion: 1 });
});

test("rename pairing, set members as separate assets, untracked kept, ignored dropped", () => {
  const w = wt(1, "c-w");
  const headTree = { "art/a.png": "A", "art/s1.png": "1", "art/s2.png": "2" };
  const idx = foldIndex(
    world({
      canon: { "art/a.png": ["A"], "art/s1.png": ["1"], "art/s2.png": ["2"] },
      linked: [
        {
          co: w,
          files: {
            "art/b.png": ["A"],
            "art/s1.png": ["1x"],
            "art/s2.png": ["2x"],
            "art/new.png": ["n"],
            "art/tmp.png": ["t"],
          },
          head: headTree,
          base: "c-b",
          baseTree: headTree,
        },
      ],
      ignored: { [w.id]: { "art/b.png": false, "art/new.png": false, "art/tmp.png": true } },
    }),
  );
  const A = idx.assets;
  assert.deepEqual(A[pathKey("art/a.png")].deletedIn, [w.id]);
  assert.deepEqual(A[pathKey("art/a.png")].movedTo, [{ path: "art/b.png", checkouts: [w.id] }]);
  assert.deepEqual(A[pathKey("art/b.png")].movedFrom, [{ path: "art/a.png", checkouts: [w.id] }]);
  assert.equal(A[pathKey("art/s1.png")].versions[0].kind, "modified");
  assert.equal(A[pathKey("art/s2.png")].versions[0].kind, "modified");
  assert.equal(A[pathKey("art/new.png")].versions[0].kind, "added");
  assert.equal(A[pathKey("art/new.png")].current, null);
  assert.equal(A[pathKey("art/tmp.png")], undefined, "ignored: it can never merge");
});
