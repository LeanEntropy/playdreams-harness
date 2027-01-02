import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { readTextChunks } from "./png-text-chunk.mjs";
import { discoverBrowser } from "./store-image-baker.mjs";
import { PAYLOAD_KEYWORD, runOverlay } from "./text-overlay.mjs";

const payload = {
  text_template: "{{line}}",
  variables: [{ key: "line", value: "Café 🎉 日本" }],
  font_family: "Noto Sans JP",
  size: 48,
  color: "#FFFFFF",
  align: "center",
  bbox: [{ x: 10, y: 10, w: 300, h: 80 }],
  canvas_width: 320,
  canvas_height: 100,
  overflow: "shrink",
};

function fakeDeps(onLaunch = () => {}) {
  const px = Buffer.alloc(320 * 100 * 4);
  px[4 * 500 + 3] = 255;
  const png = encodePng({ width: 320, height: 100, data: px });
  const page = {
    send: async () => {},
    evaluate: async (e) => (e.includes("overlay-text") ? 40 : true),
    close: () => {},
  };
  return {
    discoverBrowser: () => ({ path: "chrome", kind: "chrome" }),
    launchPage: async () => {
      onLaunch();
      return { ok: true, page };
    },
    screenshot: async () => png,
  };
}

test("a valid payload writes a PNG that carries its own payload", async () => {
  const dir = makeTempDir("overlay-");
  try {
    const out = join(dir, "card.png");
    const { v } = await runOverlay({ payload, out, baseDir: dir, deps: fakeDeps() });
    assert.equal(v.status, "pass");
    const chunks = readTextChunks(readFileSync(out));
    const chunk = chunks.find((c) => c.keyword === PAYLOAD_KEYWORD);
    assert.deepEqual(JSON.parse(chunk.text), payload);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing variable fails before any browser starts", async () => {
  let launched = false;
  const deps = fakeDeps(() => {
    launched = true;
  });
  const bad = { ...payload, variables: [] };
  const { v } = await runOverlay({ payload: bad, out: "unused.png", baseDir: ".", deps });
  assert.equal(v.status, "fail");
  assert.match(v.reason, /undefined variable/);
  assert.equal(launched, false);
});

const browser = discoverBrowser();
test("real render: glyphs paint and the corners stay transparent", {
  skip: !browser && "no headless browser on this box",
}, async () => {
  const dir = makeTempDir("overlay-real-");
  try {
    const out = join(dir, "real.png");
    const { v } = await runOverlay({ payload, out, baseDir: dir });
    assert.equal(v.status, "pass", v.reason);
    const img = decodePng(readFileSync(out));
    assert.equal(img.width, 320);
    assert.equal(img.height, 100);
    assert.equal(img.data[3], 0, "top-left corner is transparent");
    let ink = 0;
    for (let i = 3; i < img.data.length; i += 4) if (img.data[i] > 0) ink++;
    assert.ok(ink > 200, `expected painted glyphs, got ${ink} px`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
