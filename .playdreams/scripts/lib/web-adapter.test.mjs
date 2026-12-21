// Adapter classification and the bounded web-capture output (lib/web-adapter.mjs).
import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resolveRetention } from "./screenshot-retention.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { capturesToPrune, classifyAdapter, pruneCaptures } from "./web-adapter.mjs";

test("SwiftShader (headless Chromium default) is software", () => {
  const a = classifyAdapter({
    vendor: "Google Inc. (Google)",
    renderer:
      "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)",
  });
  assert.equal(a.software, true);
  assert.match(a.label, /\[SOFTWARE\]$/);
});

test("llvmpipe and the Windows basic render driver are software", () => {
  assert.equal(classifyAdapter({ renderer: "llvmpipe (LLVM 15.0.7, 256 bits)" }).software, true);
  assert.equal(
    classifyAdapter({
      renderer: "ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)",
    }).software,
    true,
  );
});

test("real GPUs (discrete and integrated) are not software", () => {
  for (const renderer of [
    "ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 (0x00002882) Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "ANGLE (Intel, Intel(R) UHD Graphics (0x00009A60) Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "Apple M2",
  ]) {
    const a = classifyAdapter({ vendor: "x", renderer });
    assert.equal(a.software, false, renderer);
    assert.doesNotMatch(a.label, /SOFTWARE/);
  }
});

test("no WebGL context -> unknown, never a silent 'real GPU'", () => {
  const a = classifyAdapter({});
  assert.equal(a.unknown, true);
  assert.equal(a.software, null);
});

const name = (label, iso) => `${label}-${iso.replace(/[:.]/g, "-")}.png`;

test("retention keeps the newest N by the timestamp in the name and ignores foreign files", () => {
  const files = [
    name("day", "2026-12-08T21:38:07.914Z"),
    name("day", "2026-12-09T10:00:00.000Z"),
    name("night", "2026-12-10T10:00:00.000Z"),
    name("hud", "2026-12-07T10:00:00.000Z"),
    "notes.txt",
    "hand-made.png",
  ];
  const doomed = capturesToPrune(files, { keep: 2 });
  assert.deepEqual(
    doomed.sort(),
    [name("day", "2026-12-08T21:38:07.914Z"), name("hud", "2026-12-07T10:00:00.000Z")].sort(),
  );
});

test("retention never deletes the protected (just written) capture; keep 0 = keep all", () => {
  const files = [name("a", "2026-12-01T00:00:00.000Z"), name("b", "2026-12-02T00:00:00.000Z")];
  assert.deepEqual(capturesToPrune(files, { keep: 1, protect: [`C:/x/${files[0]}`] }), []);
  assert.deepEqual(capturesToPrune(files, { keep: 0 }), []);
});

test("pruneCaptures removes the PNG and its .png.json and .rects.json sidecars", () => {
  const d = makeTempDir("pd-webadapter-");
  const old = name("day", "2026-12-01T00:00:00.000Z");
  const keep = name("day", "2026-12-02T00:00:00.000Z");
  for (const f of [old, `${old}.json`, old.replace(/\.png$/, ".rects.json"), keep, `${keep}.json`])
    writeFileSync(join(d, f), "x");
  const r = pruneCaptures(d, { keep: 1 });
  assert.equal(r.removed, 1);
  assert.deepEqual(readdirSync(d).sort(), [keep, `${keep}.json`].sort());
});

// The env reader moved to the one retention setting (lib/screenshot-retention.mjs); the old key is
// still honoured there as an alias of PLAYDREAMS_SCREENSHOT_RETENTION.
test("PLAYDREAMS_WEB_CAPTURE_KEEP parses, defaults to 200, rejects junk", () => {
  const keep = (env) => resolveRetention({ env }).keep;
  assert.equal(keep({}), 200);
  assert.equal(keep({ PLAYDREAMS_WEB_CAPTURE_KEEP: "30" }), 30);
  assert.equal(keep({ PLAYDREAMS_WEB_CAPTURE_KEEP: "0" }), 0);
  assert.equal(keep({ PLAYDREAMS_WEB_CAPTURE_KEEP: "lots" }), 200);
});
