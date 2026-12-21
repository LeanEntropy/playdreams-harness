import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { COMPOSITE_KEYWORD } from "./jen-color-check.mjs";
import { buildComposite, compositeFiles, scaleToHeight } from "./jen-composite.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { readTextChunks } from "./png-text-chunk.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "jen-composite.mjs");
const solid = (w, h, rgb) => {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([...rgb, 255], i * 4);
  return { width: w, height: h, data };
};
const px = (img, x, y) =>
  Array.from(img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 3));

test("scaleToHeight keeps the aspect and the colour", () => {
  const s = scaleToHeight(solid(200, 100, [200, 40, 40]), 50);
  assert.equal(s.width, 100);
  assert.equal(s.height, 50);
  assert.deepEqual(px(s, 10, 10), [200, 40, 40]);
});

test("buildComposite: reference left, render right, differing aspects kept unpadded", () => {
  const c = buildComposite([[solid(160, 90, [255, 0, 0]), solid(90, 90, [0, 0, 255])]], {
    height: 90,
  });
  // PAD 12 + 160 + GAP 8 + 90 + PAD 12
  assert.equal(c.width, 282);
  assert.deepEqual(px(c, 12 + 80, 12 + 45), [255, 0, 0]);
  assert.deepEqual(px(c, 12 + 160 + 8 + 45, 12 + 45), [0, 0, 255]);
});

test("compositeFiles writes a marked PNG with one row per pair; no score anywhere", () => {
  const dir = makeTempDir("jen-composite-");
  const paths = ["r1", "c1", "r2", "c2"].map((n, i) => {
    const p = join(dir, `${n}.png`);
    writeFileSync(p, encodePng(solid(64 + i * 8, 48, [40 * i, 100, 200])));
    return p;
  });
  const out = join(dir, "sub", "compare.png");
  const r = compositeFiles(paths, { out, height: 64, title: "Hero screen" });
  assert.equal(r.status, "pass");
  assert.equal(r.pairs, 2);
  assert.equal(
    Object.keys(r).some((k) => /score|similar/i.test(k)),
    false,
  );
  const bytes = readFileSync(out);
  assert.equal(decodePng(bytes).height, r.height);
  const mark = readTextChunks(bytes).find((t) => t.keyword === COMPOSITE_KEYWORD);
  assert.equal(JSON.parse(mark.text).pairs, 2);
});

test("bad usage and missing inputs are refused with verdict.mjs exit codes", () => {
  const dir = makeTempDir("jen-composite-");
  const a = join(dir, "a.png");
  writeFileSync(a, encodePng(solid(32, 32, [1, 2, 3])));
  assert.equal(compositeFiles([a], { out: join(dir, "o.png") }).status, "unverifiable");
  assert.equal(compositeFiles([a, a], {}).status, "unverifiable");
  assert.equal(
    compositeFiles([a, join(dir, "missing.png")], { out: join(dir, "o.png") }).status,
    "absent",
  );
  const run = (...args) => {
    try {
      execFileSync(process.execPath, [CLI, ...args], {
        windowsHide: true,
        env: spawnEnvForTests(),
        stdio: "pipe",
      });
      return 0;
    } catch (e) {
      return e.status;
    }
  };
  assert.equal(run("--out", join(dir, "o.png"), a, join(dir, "missing.png")), 3);
  assert.equal(run("--out", join(dir, "o.png"), a), 2);
  assert.equal(run("--out", join(dir, "o.png"), a, a, "--labels", "REF,BUILD"), 0);
});
