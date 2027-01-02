import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PORT, rawRequest, res, TOKEN } from "./lib/sprite-studio-api-testkit.mjs";
import { importFixtureTake, makeRepo } from "./lib/sprite-studio-take-fixture.mjs";
import { frameUrl, handleMedia, parseMediaUrl } from "./sprite-studio-media.mjs";
import { frameLeaf, paths } from "./sprite-studio-paths.mjs";

const IDS = { characterId: "hero", actionId: "walk", takeId: "t-001", set: "clean" };

async function served(root, url, headers) {
  const r = res();
  await handleMedia(rawRequest("GET", url, null, headers), r, { root, port: PORT, token: TOKEN });
  return r;
}

test("a clean frame is served by id, byte for byte, as image/png", async () => {
  const { root } = makeRepo("ss-media-frame-");
  importFixtureTake(root, { count: 4 });
  const r = await served(root, frameUrl({ ...IDS, index: 3 }));
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers["Content-Type"], "image/png");
  assert.deepEqual(
    r.body,
    readFileSync(join(paths(root).frameSetDir("hero", "walk", "t-001", "clean"), frameLeaf(3))),
  );
});

test("the frame route parses one shape and nothing else", () => {
  assert.deepEqual(parseMediaUrl("/media/art-studio/hero/frame/walk/t-001/raw/12.png"), {
    kind: "frame",
    characterId: "hero",
    actionId: "walk",
    takeId: "t-001",
    set: "raw",
    index: 12,
  });
  for (const bad of [
    "/media/art-studio/hero/frame/walk/t-001/clean/0.png",
    "/media/art-studio/hero/frame/walk/t-001/clean/07.png",
    "/media/art-studio/hero/frame/walk/t-1/clean/7.png",
    "/media/art-studio/hero/frame/walk/t-001/matte/7.png",
    "/media/art-studio/hero/frame/walk/t-001%2f..%2f..%2fclean/7.png",
    "/media/art-studio/hero/frame/Walk/t-001/clean/7.png",
    "/media/art-studio/hero/frame/walk/t-001/clean/7.json",
  ])
    assert.equal(parseMediaUrl(bad), null, bad);
});

test("a frame needs the token, a recorded take and an existing file", async () => {
  const { root } = makeRepo("ss-media-frame-refuse-");
  importFixtureTake(root, { count: 2 });
  assert.equal(
    (await served(root, frameUrl({ ...IDS, index: 1 }), { "x-sprite-studio-token": "" }))
      .statusCode,
    403,
  );
  for (const url of [
    frameUrl({ ...IDS, index: 9 }),
    frameUrl({ ...IDS, takeId: "t-002", index: 1 }),
    frameUrl({ ...IDS, actionId: "run", index: 1 }),
    frameUrl({ ...IDS, characterId: "nobody", index: 1 }),
  ])
    assert.equal((await served(root, url)).statusCode, 404, url);
});
