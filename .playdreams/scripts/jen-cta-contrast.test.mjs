// A32: per-screen CTA contrast — the CTA vs the backdrop around it, and the CTA vs the secondary
// action — measured on the capture, so a game-wide recolour cannot sink one screen's CTA unnoticed.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ctaContrast, ctaMapCheck, parseRect, resolveRegion } from "./jen-cta-contrast.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

// A W x H image: background `bg`, then each [x, y, w, h, grey] box painted on top.
function screen(w, h, bg, boxes) {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let v = bg;
      for (const [bx, by, bw, bh, g] of boxes)
        if (x >= bx && x < bx + bw && y >= by && y < by + bh) v = g;
      const i = (y * w + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = 255;
    }
  return { width: w, height: h, data };
}

const CTA = { x: 40, y: 100, w: 80, h: 30 };
const SEC = { x: 40, y: 150, w: 80, h: 30 };

test("parseRect reads x,y,w,h and refuses anything else", () => {
  assert.deepEqual(parseRect("40,100,80,30"), CTA);
  assert.equal(parseRect("PlayButton"), null);
  assert.equal(parseRect("1,2,0,4"), null);
});

test("a bright CTA on a dark backdrop passes; the backdrop defaults to a ring around the CTA", () => {
  const img = screen(160, 240, 30, [[40, 100, 80, 30, 240]]);
  const r = ctaContrast(img, { cta: CTA });
  assert.equal(r.status, "pass");
  assert.ok(r.ctaVsBackdrop > 3, `ratio ${r.ctaVsBackdrop}`);
});

test("a CTA that blends into its backdrop fails (below 3:1, WCAG 1.4.11 non-text contrast)", () => {
  const img = screen(160, 240, 200, [[40, 100, 80, 30, 225]]);
  const r = ctaContrast(img, { cta: CTA });
  assert.equal(r.status, "fail");
  assert.match(r.findings.join(" "), /CTA vs backdrop .* < 3:1/);
});

test("a secondary that stands out more than the CTA fails the hierarchy check", () => {
  const img = screen(160, 240, 30, [
    [40, 100, 80, 30, 150],
    [40, 150, 80, 30, 255],
  ]);
  const r = ctaContrast(img, { cta: CTA, secondary: SEC });
  assert.equal(r.status, "fail");
  assert.match(r.findings.join(" "), /secondary .* stands out at least as much as the CTA/);
  assert.ok(r.ctaVsSecondary > 1);
});

test("node names resolve through the capture's rects sidecar; a missing node is unverifiable", () => {
  const doc = {
    schemaVersion: 1,
    space: "image",
    image: { w: 160, h: 240 },
    nodes: [{ name: "Play", path: "Root/Play", visible: true, rect: CTA }],
  };
  assert.deepEqual(resolveRegion("Play", doc), { ok: true, rect: CTA });
  assert.equal(resolveRegion("Shop", doc).ok, false);
  assert.equal(resolveRegion("Shop", null).ok, false);
  assert.deepEqual(resolveRegion("1,2,3,4", null), { ok: true, rect: { x: 1, y: 2, w: 3, h: 4 } });
});

test("ctaMapCheck: no map or no entry is null; a declared screen is measured", () => {
  const root = makeTempDir("jen-cta-");
  const png = join(root, "shots", "home.png");
  mkdirSync(join(root, "shots"), { recursive: true });
  writeFileSync(png, encodePng(screen(160, 240, 200, [[40, 100, 80, 30, 225]])));
  assert.equal(ctaMapCheck(root, png), null);
  mkdirSync(join(root, ".playdreams", "var", "jen"), { recursive: true });
  const map = join(root, ".playdreams", "var", "jen", "cta-map.json");
  writeFileSync(map, JSON.stringify({ other: { cta: "1,1,2,2" } }));
  assert.equal(ctaMapCheck(root, png), null);
  writeFileSync(map, JSON.stringify({ home: { cta: "40,100,80,30" } }));
  assert.equal(ctaMapCheck(root, png).status, "fail");
  writeFileSync(map, JSON.stringify({ home: { cta: "PlayButton" } }));
  assert.equal(ctaMapCheck(root, png).status, "unverifiable", "no rects sidecar for a node name");
});
