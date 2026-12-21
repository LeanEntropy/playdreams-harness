// G3: the gallery API on categories (plan 2026-11-20 §4, §10): facets, category=, legacy params,
// item and asset fields, launch independence.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { stateFor } from "./art-gallery-api.mjs";
import { categoryOfQuery, galleryContext } from "./art-gallery-categories.mjs";
import { pathIdOf } from "./art-index.mjs";
import { pathKey } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { assertNoAbsPath, call, gitScene, makeRepo, png, put } from "./lib/art-gallery-testkit.mjs";

const pid = (rel) => pathIdOf(pathKey(rel));
const PRESETS = `[preset.0]

name="Web"
platform="Web"
export_filter="all_resources"
include_filter=""
exclude_filter="assets/_raw/*"
`;

function godotRepo() {
  const files = {
    "Game/assets/a.png": png(1),
    "Game/assets/_raw/b.png": png(2),
    "Game/candidates/c.png": png(3),
    "art/marketing/m.png": png(4),
    "concepts/w.png": png(5),
  };
  const r = makeRepo("g3-cat-", files);
  put(r.repoRoot, "Game/project.godot", Buffer.from("config_version=5\n"));
  put(r.repoRoot, "Game/export_presets.cfg", Buffer.from(PRESETS));
  put(r.repoRoot, "Game/candidates/.gdignore", Buffer.from(""));
  const ids = {};
  for (const rel of Object.keys(files))
    ids[rel] = recordArt(r.repoRoot, {
      files: [join(r.repoRoot, rel)],
      origin: "generated",
      actor: { type: "agent", name: "jen" },
    }).artId;
  return { ...r, ids };
}

const paths = (r) => r.json.items.map((i) => i.path).sort();

test("categoryOfQuery: category wins; legacy inProgress, inBuild and location map; junk is All", () => {
  const q = (s) => categoryOfQuery(new URLSearchParams(s));
  assert.equal(q("category=game&location=marketing"), "game");
  assert.equal(q("category=progress"), "progress");
  assert.equal(q("inProgress=1"), "progress");
  assert.equal(q("inBuild=true"), "game");
  assert.equal(q("location=build"), "game");
  assert.equal(q("location=marketing"), "marketing");
  assert.equal(q("location=wip"), "");
  assert.equal(q("location=studio"), "");
  assert.equal(q("category=bogus"), "");
  assert.equal(q(""), "");
});

test("facets carry category counts; category=game is exactly the In Game set", async () => {
  const { ctx, repoRoot } = godotRepo();
  const f = await call(ctx, "GET", "gallery/facets");
  assert.deepEqual(f.json.facets.category, {
    all: 5,
    game: 1,
    marketing: 1,
    progress: 0,
    starred: 0,
    nosource: 0,
    agent: 0,
    screenshots: 0, // the Screenshots chip (owner request 2026-12-16)
  });
  const game = await call(ctx, "GET", "gallery?versions=1&category=game");
  assert.deepEqual(paths(game), ["Game/assets/a.png"]);
  assert.deepEqual(game.json.items[0].categories, {
    inGame: true,
    marketing: false,
    inProgress: false,
  });
  const mkt = await call(ctx, "GET", "gallery?versions=1&category=marketing");
  assert.deepEqual(paths(mkt), ["art/marketing/m.png"]);
  assert.equal((await call(ctx, "GET", "gallery?versions=1")).json.total, 5);
  for (const r of [f, game, mkt]) assertNoAbsPath(r, repoRoot);
});

test("legacy params: location=build and inBuild=true are In Game; location=wip is All", async () => {
  const { ctx } = godotRepo();
  const game = await call(ctx, "GET", "gallery?versions=1&category=game");
  for (const legacy of ["location=build", "inBuild=true"]) {
    const r = await call(ctx, "GET", `gallery?versions=1&${legacy}`);
    assert.equal(r.body, game.body, legacy);
  }
  assert.equal((await call(ctx, "GET", "gallery?versions=1&location=wip")).json.total, 5);
  assert.equal((await call(ctx, "GET", "gallery?location=build")).json.total, 1, "plain list too");
});

test("item route: categories in words and the In Game reason", async () => {
  const { ctx, ids } = godotRepo();
  const a = (await call(ctx, "GET", `gallery/item/${ids["Game/assets/a.png"]}`)).json;
  assert.deepEqual(a.categories, { inGame: true, marketing: false, inProgress: false });
  assert.equal(a.inGameDetail.inGame, true);
  assert.equal(a.inGameDetail.basis, "godot-presets");
  assert.deepEqual(a.inGameDetail.presets, ["Web"]);
  const b = (await call(ctx, "GET", `gallery/item/${ids["Game/assets/_raw/b.png"]}`)).json;
  assert.equal(b.categories.inGame, false);
  assert.match(b.inGameDetail.reason, /_raw/);
  const c = (await call(ctx, "GET", `gallery/item/${ids["Game/candidates/c.png"]}`)).json;
  assert.equal(c.categories.inGame, false);
  assert.match(c.inGameDetail.reason, /gdignore/i);
  const m = (await call(ctx, "GET", `gallery/item/${ids["art/marketing/m.png"]}`)).json;
  assert.deepEqual(m.categories, { inGame: false, marketing: true, inProgress: false });
});

/** Primary: hero + tree. w1 modifies hero and adds a worktree-only file. */
const scene = () =>
  gitScene(
    "g3-ver-",
    { "art/hero.png": png(1, 4, 4), "Game/tree.png": png(2, 4, 4) },
    { w1: { "art/hero.png": png(9, 4, 4), "art/new.png": png(5, 3, 3) } },
  );

test("category=progress equals inProgress=1; worktree-only items count in All", async () => {
  const s = await scene();
  const ctx = s.ctxFor(s.home);
  const prog = await call(ctx, "GET", "gallery?versions=1&category=progress&sort=path");
  const legacy = await call(ctx, "GET", "gallery?versions=1&inProgress=1&sort=path");
  assert.equal(prog.body, legacy.body);
  assert.deepEqual(
    prog.json.items.map((i) => i.path),
    ["art/hero.png", "art/new.png"],
  );
  assert.ok(prog.json.items.every((i) => i.categories.inProgress));
  const f = (await call(ctx, "GET", "gallery/facets")).json.facets;
  assert.deepEqual(f.category, {
    all: 3,
    game: 1,
    marketing: 0,
    progress: 2,
    starred: 0,
    nosource: 2,
    agent: 0,
    screenshots: 0, // the Screenshots chip (owner request 2026-12-16)
  });
});

test("asset route: categories and inGameDetail", async () => {
  const s = await scene();
  const ctx = s.ctxFor(s.home);
  const tree = (await call(ctx, "GET", `gallery/asset/${pid("Game/tree.png")}`)).json;
  assert.deepEqual(tree.categories, { inGame: true, marketing: false, inProgress: false });
  assert.equal(tree.inGameDetail.approximate, true);
  assert.equal(tree.inGameDetail.basis, "game-dir");
  const fresh = (await call(ctx, "GET", `gallery/asset/${pid("art/new.png")}`)).json;
  assert.deepEqual(fresh.categories, { inGame: false, marketing: false, inProgress: true });
});

test("launch independence: category routes are byte-identical from any checkout", async () => {
  const s = await scene();
  const routes = [
    "gallery?versions=1&category=progress",
    "gallery?versions=1&category=game",
    "gallery/facets",
    `gallery/asset/${pid("art/new.png")}`,
  ];
  const settled = async (ctx, rest) => {
    let r;
    for (let i = 0; i < 20; i++) {
      r = await call(ctx, "GET", rest);
      if (rest !== "gallery/facets" || (r.json.scan.complete && r.json.index.complete)) break;
    }
    return r;
  };
  await settled(s.ctxFor(s.home), "gallery/facets");
  for (const rest of routes) {
    const a = await settled(s.ctxFor(s.home), rest);
    const b = await settled(s.ctxFor(s.roots.w1), rest);
    assert.equal(a.status, 200, rest);
    assert.equal(b.body, a.body, rest);
  }
});

test("galleryContext: agent output fails open without git facts, follows them with", () => {
  const r = makeRepo("g3-agent-", { "concepts/w.png": png(5) });
  const id = recordArt(r.repoRoot, {
    files: [join(r.repoRoot, "concepts/w.png")],
    origin: "unknown",
    actor: { type: "agent", name: "jen" },
  }).artId;
  const state = stateFor(r.repoRoot, {});
  const rec = state.index.records.get(id);
  assert.ok(rec);
  assert.equal(state.loc.git?.ok, false, "a temp dir is no git repo");
  assert.equal(galleryContext(state).agentOutput?.(rec), false);
  const git = { ok: true, reason: null, ignoredDirs: [], statusOf: () => "untracked" };
  assert.equal(galleryContext({ ...state, loc: { ...state.loc, git } }).agentOutput?.(rec), true);
});
