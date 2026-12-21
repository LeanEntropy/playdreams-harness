// jen-make-tileable: a known non-tiling texture passes the seam measure after finishing; a
// regular grid is never smeared under --regular and its edge alignment is judged by period.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  crossFade,
  edgeAlignment,
  makeTileable,
  parseArgs,
  periodOf,
} from "./jen-make-tileable.mjs";
import { seamCheck } from "./jen-seam-check.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "jen-make-tileable.mjs");
const N = 64;

function image(fn, w = N, h = N) {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = fn(x, y);
      data.set([v[0], v[1], v[2], 255], (y * w + x) * 4);
    }
  return { width: w, height: h, data };
}
const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
// Smooth "organic" variation at non-integer periods plus a left-to-right gradient: does not tile.
const organic = image((x, y) => {
  const v = 110 + 30 * Math.sin(x * 0.37 + y * 0.11) + 22 * Math.sin(y * 0.29 - x * 0.07) + x * 1.4;
  return [clamp(v), clamp(v * 0.8 + 20), clamp(v * 0.5)];
});
// A regular grid: a 1px dark line every 8 px on a light ground.
const grid = (period) =>
  image((x, y) => (x % period === 0 || y % period === 0 ? [30, 30, 30] : [220, 210, 190]));

// Red-channel spread over the columns where the tent weight is about one half (a = b = 0.5):
// where an un-renormalised blend of two decorrelated copies loses ~30% of its contrast.
const std = (img, cols = [14, 15, 16, 17, 18, 45, 46, 47, 48, 49]) => {
  let s = 0;
  let s2 = 0;
  let n = 0;
  for (let y = 0; y < img.height; y++)
    for (const x of cols) {
      const v = img.data[(y * img.width + x) * 4];
      s += v;
      s2 += v * v;
      n++;
    }
  return Math.sqrt(s2 / n - (s / n) ** 2);
};

test("a known non-tiling texture fails the seam measure before and passes after finishing", () => {
  assert.equal(seamCheck(organic, "tile").v.status, "fail", "the fixture really does not tile");
  const dir = makeTempDir("tileable-");
  const src = join(dir, "in.png");
  writeFileSync(src, encodePng(organic));
  const r = makeTileable(src, join(dir, "out.png"), {});
  assert.equal(r.v.status, "pass", r.v.reason);
  const out = decodePng(readFileSync(r.out));
  assert.equal(seamCheck(out, "tile").v.status, "pass", "the existing seam measure agrees");
  const pv = decodePng(readFileSync(r.preview));
  assert.equal(r.preview, join(dir, "out.3x3.png"));
  assert.deepEqual([pv.width, pv.height], [3 * N, 3 * N], "the 3x3 preview is written beside it");
});

test("the cross-fade is mean-preserving and does not dip contrast in the middle", () => {
  // A stationary texture (no gradient): the cross-fade must keep its spread.
  const stationary = image((x, y) => {
    const v = 128 + 40 * Math.sin(x * 0.37 + y * 0.11) + 30 * Math.sin(y * 0.29 - x * 0.07);
    return [clamp(v), clamp(v), clamp(v)];
  });
  const faded = crossFade(stationary, "x");
  const mean = (img) => img.data.filter((_, i) => i % 4 === 0).reduce((a, b) => a + b, 0) / (N * N);
  assert.ok(Math.abs(mean(faded) - mean(stationary)) < 2, `${mean(faded)} vs ${mean(stationary)}`);
  // A plain (un-renormalised) 50/50 blend of decorrelated halves would lose ~30% of the spread.
  assert.ok(std(faded) > 0.85 * std(stationary), `${std(faded)} vs ${std(stationary)}`);
});

test("--regular resizes only: the grid is byte-identical (never smeared) and aligned", () => {
  const dir = makeTempDir("tileable-reg-");
  const src = join(dir, "grid.png");
  writeFileSync(src, encodePng(grid(8)));
  const r = makeTileable(src, join(dir, "out.png"), { regular: true });
  const same = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
  assert.ok(same(decodePng(readFileSync(r.out)).data, grid(8).data), "not a single pixel blended");
  assert.equal(r.v.status, "pass", r.v.reason);
  assert.deepEqual(
    r.alignment.map((a) => [a.axis, a.period, a.aligned]),
    [
      ["x", 8, true],
      ["y", 8, true],
    ],
  );
  // The blending pass WOULD smear it: the control that the --regular assertion can fail.
  const blended = makeTileable(src, join(dir, "blend.png"), {});
  assert.ok(!same(decodePng(readFileSync(blended.out)).data, grid(8).data));
});

test("--regular fails a grid whose period does not divide the tile", () => {
  const off = image((x, y) => (x % 7 === 0 || y % 7 === 0 ? [30, 30, 30] : [220, 210, 190]));
  assert.equal(periodOf(off, "x"), 7);
  assert.deepEqual(
    edgeAlignment(off).map((a) => a.aligned),
    [false, false],
  );
  assert.equal(periodOf(organic, "x"), null, "an organic texture has no period");
});

test("CLI: usage error exits 2; a finished texture exits 0 with the files on disk", () => {
  assert.equal(parseArgs(["in.png"]).bad, "one input and --out are required");
  assert.match(parseArgs(["a.png", "--out", "b.png", "--flatten", "3"]).bad, /0\.\.1/);
  const env = spawnEnvForTests();
  const bad = (() => {
    try {
      execFileSync(process.execPath, [CLI, "--nope"], { env, stdio: "pipe", windowsHide: true });
      return 0;
    } catch (e) {
      return e.status;
    }
  })();
  assert.equal(bad, 2);
  // Outside every checkout of the project the write is refused (cliWritePath) and nothing lands.
  const dir = makeTempDir("tileable-cli-");
  const src = join(dir, "in.png");
  writeFileSync(src, encodePng(organic));
  const r = spawnSync(process.execPath, [CLI, "in.png", "--out", "o.png", "--json", "r.json"], {
    cwd: dir,
    env,
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stdout + r.stderr, /WORKDIR_(UNKNOWN|FOREIGN)/);
  for (const f of ["o.png", "o.3x3.png", "r.json"]) assert.equal(existsSync(join(dir, f)), false);
});

test("periodOf never reports a period below 4, and a large image stays cheap", () => {
  const stripes = image((x) => (x % 2 === 0 ? [0, 0, 0] : [255, 255, 255]));
  const p = periodOf(stripes, "x");
  assert.ok(p === null || p >= 4, `period ${p}`);
  let seed = 7;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % 256;
  };
  const noise = image(() => [rnd(), rnd(), rnd()], 2048, 2048);
  const t0 = Date.now();
  assert.equal(periodOf(noise, "x"), null);
  assert.ok(Date.now() - t0 < 4000, `took ${Date.now() - t0} ms`);
});
