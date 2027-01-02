// Phase 3 test tools without a page: art_test_seam, art_test_alpha, art_test_size. Each flags a
// known-bad asset (a seam break, a halo, the wrong size) and passes a known-good one. Fixtures are
// tiny PNGs generated here; nothing spawns.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { importFixtureTake, makeRepo } from "../lib/sprite-studio-take-fixture.mjs";
import { encodePng } from "../png-codec.mjs";
import { paths } from "../sprite-studio-paths.mjs";
import { ACTIONS, invoke, MODEL_ONLY } from "./action-registry.mjs";

const run = (name, args, deps) => invoke(name, args, { via: "mcp" }, { deps });
const img = (w, h, px) => {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(px(x, y), (y * w + x) * 4);
  return { width: w, height: h, data };
};
function project() {
  const { repo, root } = makeRepo("pd-art-test-");
  const put = (rel, image) => {
    const abs = join(repo, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, encodePng(image));
    return rel;
  };
  return { repo, root, put, deps: { studio: { repoRoot: repo, root } } };
}

const s = (v) => Math.round(128 + 100 * v);
const tileGood = img(32, 32, (x, y) => [
  s(Math.sin((2 * Math.PI * x) / 32)),
  s(Math.cos((2 * Math.PI * y) / 32)),
  90,
  255,
]);
const tileBad = img(32, 32, (x, y) => [x * 8, y * 8, 90, 255]);

// A dark disc on a clear canvas with a 2 px soft rim; `rim` colours that rim (white = a halo).
const disc = (rim) =>
  img(32, 32, (x, y) => {
    const d = Math.hypot(x - 15.5, y - 15.5);
    if (d > 12) return [0, 0, 0, 0];
    if (d > 10) return [...rim, Math.round(255 * (12 - d) * 0.45)];
    return [60, 60, 60, 255];
  });

test("the five art_test tools are registry entries, each argued into MODEL_ONLY", () => {
  for (const n of ["art_test_seam", "art_test_alpha", "art_test_size"]) {
    const e = ACTIONS.find((a) => a.name === n);
    assert.ok(e, n);
    assert.equal(e.paid, false);
    assert.equal(e.destructive, false);
    assert.ok(MODEL_ONLY.get(n), `${n} has a MODEL_ONLY reason`);
  }
});

test("art_test_seam: a tile whose edges wrap passes; a ramp with a seam break fails", async () => {
  const p = project();
  const good = await run("art_test_seam", { path: p.put("art/good.png", tileGood) }, p.deps);
  assert.equal(good.verdict.status, "pass");
  assert.equal(good.mode, "tile");
  const bad = await run("art_test_seam", { path: p.put("art/bad.png", tileBad) }, p.deps);
  assert.equal(bad.verdict.status, "fail");
  assert.ok(bad.pairs.some((x) => !x.seamless));
  assert.equal(bad.untrusted.path, "art/bad.png");
});

test("art_test_seam: a take loop that wraps cleanly passes, a jump from last to first fails", async () => {
  const p = project();
  const ids = { characterId: "hero", actionId: "walk", takeId: "t-001" };
  importFixtureTake(p.root, { count: 4 });
  const dir = paths(p.root).frameSetDir(ids.characterId, ids.actionId, ids.takeId, "clean");
  const solid = (c) => encodePng(img(8, 8, () => [c, c, c, 255]));
  const write = (cs) => {
    for (const [i, c] of cs.entries()) writeFileSync(join(dir, `f_00${i + 1}.png`), solid(c));
  };
  write([10, 40, 70, 10]);
  const good = await run("art_test_seam", ids, p.deps);
  assert.equal(good.verdict.status, "pass");
  assert.equal(good.loop.band, "good");
  write([0, 80, 160, 255]);
  const bad = await run("art_test_seam", ids, p.deps);
  assert.equal(bad.verdict.status, "fail");
  assert.equal(bad.loop.band, "bad");
  assert.ok(Array.isArray(bad.suggested.order));
});

test("art_test_alpha: a clean soft cut-out passes, a light halo on the rim fails", async () => {
  const p = project();
  const good = await run(
    "art_test_alpha",
    { path: p.put("art/cut.png", disc([60, 60, 60])) },
    p.deps,
  );
  assert.equal(good.verdict.status, "pass", JSON.stringify(good));
  assert.equal(good.alpha.verdict, "transparent-ok");
  const bad = await run(
    "art_test_alpha",
    { path: p.put("art/halo.png", disc([255, 255, 255])) },
    p.deps,
  );
  assert.equal(bad.verdict.status, "fail");
  assert.ok(bad.halo.fraction > 0.05);
  const opaque = img(8, 8, () => [9, 9, 9, 255]);
  const flat = await run("art_test_alpha", { path: p.put("art/flat.png", opaque) }, p.deps);
  assert.equal(flat.alpha.verdict, "fully-opaque");
});

test("art_test_size: art-direction's tileSize passes the right canvas and flags the wrong one", async () => {
  const p = project();
  const ad = join(p.repo, ".playdreams/var/jen/art-direction.json");
  mkdirSync(dirname(ad), { recursive: true });
  const blank = (w, h) => img(w, h, () => [1, 2, 3, 255]);
  const right = p.put("art/t16.png", blank(16, 16));
  const wrong = p.put("art/t20.png", blank(20, 16));
  const none = await run("art_test_size", { path: right, target: "tile" }, p.deps);
  assert.equal(none.verdict.status, "absent");
  writeFileSync(ad, JSON.stringify({ palette: {}, resolution: { tileSize: [16, 16] } }));
  const ok = await run("art_test_size", { path: right, target: "tile" }, p.deps);
  assert.equal(ok.verdict.status, "pass");
  assert.deepEqual(ok.expected, { width: 16, height: 16 });
  const bad = await run("art_test_size", { path: wrong, target: "tile" }, p.deps);
  assert.equal(bad.verdict.status, "fail");
  assert.deepEqual(bad.actual, { width: 20, height: 16 });
});

test("the image tools refuse a path outside the project and a non-PNG", async () => {
  const p = project();
  await assert.rejects(run("art_test_alpha", { path: "../x.png" }, p.deps), { code: "BAD_PATH" });
  await assert.rejects(run("art_test_alpha", { path: "a.txt" }, p.deps), { code: "BAD_PATH" });
  await assert.rejects(run("art_test_alpha", {}, p.deps), { code: "BAD_ARGS" });
});
