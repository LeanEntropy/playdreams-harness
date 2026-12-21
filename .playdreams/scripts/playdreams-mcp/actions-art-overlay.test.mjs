// art_test_overlay (Phase 3): composites art onto an EXISTING run-capture PNG (never spawns a
// capture), scaled by the capture's recorded viewport (the <label>.rects.json canvasScale), and
// flags art that the capture's edge clips.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { makeRepo } from "../lib/sprite-studio-take-fixture.mjs";
import { decodePng, encodePng } from "../png-codec.mjs";
import { ACTIONS, invoke, MODEL_ONLY } from "./action-registry.mjs";

const run = (args, deps) => invoke("art_test_overlay", args, { via: "mcp" }, { deps });
const img = (w, h, rgba) => {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(rgba, i * 4);
  return { width: w, height: h, data };
};
function project() {
  const { repo, root } = makeRepo("pd-overlay-");
  const put = (rel, buf) => {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), buf);
    return rel;
  };
  put("art/red.png", encodePng(img(8, 8, [255, 0, 0, 255])));
  put("screenshots/home.png", encodePng(img(40, 30, [50, 50, 50, 255])));
  return { repo, put, deps: { studio: { repoRoot: repo, root } } };
}
const px = (png, x, y) => [
  ...png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 4),
];

test("art_test_overlay is a writing, unpaid, model-only entry", () => {
  const e = ACTIONS.find((a) => a.name === "art_test_overlay");
  assert.ok(e);
  assert.equal(e.paid || e.destructive, false);
  assert.notEqual(e.annotations?.readOnlyHint, true);
  assert.ok(MODEL_ONLY.get("art_test_overlay"));
});

test("art placed inside the capture passes and is composited into a new PNG", async () => {
  const p = project();
  const r = await run({ path: "art/red.png", capture: "screenshots/home.png", x: 4, y: 4 }, p.deps);
  assert.equal(r.verdict.status, "pass", JSON.stringify(r));
  assert.equal(r.scale.source, "none");
  assert.match(
    relative(p.repo, r.pngPath).replaceAll("\\", "/"),
    /^\.playdreams\/var\/screenshots\/studio\/overlay-/,
  );
  const out = decodePng(readFileSync(r.pngPath));
  assert.deepEqual(px(out, 5, 5), [255, 0, 0, 255]);
  assert.deepEqual(px(out, 0, 0), [50, 50, 50, 255]);
  assert.deepEqual(
    px(decodePng(readFileSync(join(p.repo, "screenshots/home.png"))), 5, 5),
    [50, 50, 50, 255],
  );
});

test("art the capture's edge clips is flagged", async () => {
  const p = project();
  const r = await run(
    { path: "art/red.png", capture: "screenshots/home.png", x: 36, y: 4 },
    p.deps,
  );
  assert.equal(r.verdict.status, "fail");
  assert.match(r.verdict.reason, /clipped/);
  assert.ok(existsSync(r.pngPath));
});

test("the capture's recorded viewport scales the art (a 2x capture draws 8 px art at 16 px)", async () => {
  const p = project();
  p.put(
    "screenshots/home.rects.json",
    JSON.stringify({
      schemaVersion: 1,
      space: "image",
      image: { w: 40, h: 30 },
      viewport: { w: 20, h: 15 },
      canvasScale: { x: 2, y: 2 },
      nodes: [],
    }),
  );
  const r = await run({ path: "art/red.png", capture: "screenshots/home.png", x: 2, y: 2 }, p.deps);
  assert.equal(r.verdict.status, "pass");
  assert.deepEqual(r.scale, { x: 2, y: 2, source: "recorded" });
  assert.deepEqual(r.box, { x: 4, y: 4, width: 16, height: 16 });
  const out = decodePng(readFileSync(r.pngPath));
  assert.deepEqual(px(out, 19, 19), [255, 0, 0, 255]);
  assert.deepEqual(px(out, 21, 21), [50, 50, 50, 255]);
});

test("a viewport argument scales when nothing was recorded; a missing capture is NOT_FOUND", async () => {
  const p = project();
  const r = await run(
    { path: "art/red.png", capture: "screenshots/home.png", viewport: { width: 20, height: 15 } },
    p.deps,
  );
  assert.deepEqual(r.scale, { x: 2, y: 2, source: "argument" });
  await assert.rejects(run({ path: "art/red.png", capture: "screenshots/none.png" }, p.deps), {
    code: "NOT_FOUND",
  });
  await assert.rejects(run({ path: "art/red.png", capture: "../out.png" }, p.deps), {
    code: "BAD_PATH",
  });
});
