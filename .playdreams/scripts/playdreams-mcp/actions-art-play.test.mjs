// art_test_play (Phase 3): the tab plays a take at its game fps, composes the strip and reports
// the painted frame intervals; the host recomputes the timing verdict from those intervals (it does
// not take the page's word) and writes the strip under .playdreams/var/screenshots/studio/.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { relative } from "node:path";
import { test } from "node:test";
import { importFixtureTake } from "../lib/sprite-studio-take-fixture.mjs";
import { encodePng } from "../png-codec.mjs";
import { storeRoot } from "../sprite-studio-paths.mjs";
import { MODEL_ONLY } from "./action-registry.mjs";
import { createStudioApp } from "./studio-app.mjs";
import {
  httpRequest,
  ignoredStoreDeps,
  makeProject,
  openLive,
  pageHeaders,
  waitFor,
} from "./studio-testkit.mjs";

const IDS = { characterId: "hero", actionId: "walk", takeId: "t-001" };
const strip = encodePng({ width: 8, height: 2, data: new Uint8Array(64).fill(90) });

async function playOnce(intervals) {
  const root = makeProject();
  const a = await createStudioApp({
    root,
    generation: 1,
    hostLinkId: "lnk_host",
    storeDeps: ignoredStoreDeps,
  });
  importFixtureTake(storeRoot(root), { count: 4 });
  const s = { port: a.port, ctx: a.ctx };
  const live = await openLive(s, { tab: "tab_p" });
  try {
    await waitFor(() => a.hub.hasTab("tab_p"), 5000, "tab");
    const pending = a.invoke("art_test_play", { ...IDS, fps: 12 }, { via: "mcp" });
    await waitFor(() => live.events.some((e) => e.event === "capture-request"), 5000, "request");
    const ask = live.events.find((e) => e.event === "capture-request").data;
    assert.equal(ask.kind, "play");
    assert.equal(ask.fps, 12);
    assert.equal(ask.takeId, "t-001");
    await httpRequest(s.port, {
      method: "POST",
      path: "/api/capture",
      headers: pageHeaders(s),
      body: {
        requestId: ask.requestId,
        tabId: "tab_p",
        png: strip.toString("base64"),
        intervals,
        fps: 12,
        frames: 4,
      },
    });
    return { root, r: await pending };
  } finally {
    live.close();
    await a.close();
  }
}

test("art_test_play is a model-only entry", () => {
  assert.ok(MODEL_ONLY.get("art_test_play"));
});

test("steady playback at the game fps passes and the strip is written", async () => {
  const { root, r } = await playOnce(Array(12).fill(1000 / 12));
  assert.equal(r.verdict.status, "pass", JSON.stringify(r));
  assert.ok(Math.abs(r.timing.measuredFps - 12) < 0.01);
  assert.equal(r.frames, 4);
  assert.match(
    relative(root, r.pngPath).replaceAll("\\", "/"),
    /^\.playdreams\/var\/screenshots\/studio\/play-/,
  );
  assert.ok(existsSync(r.pngPath));
});

test("playback with dropped frames is flagged", async () => {
  const { r } = await playOnce([83, 83, 400, 83, 400, 83, 400, 83]);
  assert.equal(r.verdict.status, "fail");
  assert.equal(r.timing.dropped, 3);
});

test("art_test_play needs a real take and an open tab", async () => {
  const root = makeProject();
  const a = await createStudioApp({
    root,
    generation: 1,
    hostLinkId: "lnk_host",
    storeDeps: ignoredStoreDeps,
  });
  try {
    await assert.rejects(a.invoke("art_test_play", IDS, { via: "mcp" }), { status: 404 });
    importFixtureTake(storeRoot(root), { count: 4 });
    await assert.rejects(a.invoke("art_test_play", IDS, { via: "mcp" }), { code: "NO_TAB" });
  } finally {
    await a.close();
  }
});
