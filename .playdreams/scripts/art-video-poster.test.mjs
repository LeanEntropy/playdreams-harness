import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { previewDir, previewFor, previewKey } from "./art-preview-cache.mjs";
import { POSTER_DEP, posterFor, posterKey, posterTime } from "./art-video-poster.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");

function solid(w, h) {
  const data = Buffer.alloc(w * h * 4, 200);
  return encodePng({ width: w, height: h, data });
}

function put(root, rel, body) {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), body);
  return { root, rel, sha256: sha(body) };
}

/** An ffmpeg runner that records its argv and writes a PNG to the output (last) argument. */
function fakeFfmpeg(png = solid(8, 8)) {
  const calls = [];
  const run = (args) => {
    calls.push(args);
    writeFileSync(args.at(-1), png);
  };
  return { calls, run };
}

const probe = (durationSec) => () => ({ durationSec, width: 64, height: 36 });
const clip = () =>
  put(makeTempDir("v2-poster-root-"), "art/clips/fly.mp4", Buffer.from("mp4-bytes"));

test("posterTime: min(1, 10% of duration); 0 when unknown", () => {
  assert.equal(posterTime(5), 0.5);
  assert.equal(posterTime(10), 1);
  assert.equal(posterTime(120), 1);
  assert.equal(posterTime(0.4), 0.04);
  for (const d of [undefined, null, 0, -3, Number.NaN, Number.POSITIVE_INFINITY, "x"])
    assert.equal(posterTime(d), 0, String(d));
});

test("poster key differs from the image preview key of the same sha", () => {
  const s = "a".repeat(64);
  assert.equal(posterKey(s, 128), previewKey(s, [POSTER_DEP], 128));
  assert.notEqual(posterKey(s, 128), previewKey(s, [], 128));
  assert.notEqual(posterKey(s, 128), posterKey(s, 256));
});

test("makes one PNG at posterTime, scaled to size; a hit skips ffmpeg", () => {
  const home = makeTempDir("v2-poster-home-");
  const src = clip();
  const ff = fakeFfmpeg();
  const r = posterFor(home, { ...src, size: 128 }, { ffmpeg: ff.run, probe: probe(5) });
  assert.equal(r.mime, "image/png");
  assert.equal(r.path, join(previewDir(home), `${posterKey(src.sha256, 128)}.png`));
  assert.ok(existsSync(r.path));
  assert.equal(ff.calls.length, 1);
  const args = ff.calls[0];
  assert.equal(args[args.indexOf("-ss") + 1], "0.5");
  assert.equal(args[args.indexOf("-i") + 1], join(src.root, src.rel));
  assert.equal(args[args.indexOf("-frames:v") + 1], "1");
  assert.match(args[args.indexOf("-vf") + 1], /min\(128,iw\).*min\(128,ih\)/);
  assert.deepEqual(
    readdirSync(previewDir(home)).filter((n) => n.endsWith(".png")),
    [`${posterKey(src.sha256, 128)}.png`],
  );
  const again = posterFor(home, { ...src, size: 128 }, { ffmpeg: ff.run, probe: probe(5) });
  assert.equal(again.path, r.path);
  assert.equal(ff.calls.length, 1);
});

test("unknown duration seeks to 0", () => {
  const ff = fakeFfmpeg();
  posterFor(
    makeTempDir("v2-poster-home-"),
    { ...clip(), size: 64 },
    {
      ffmpeg: ff.run,
      probe: () => null,
    },
  );
  assert.equal(ff.calls[0][ff.calls[0].indexOf("-ss") + 1], "0");
});

test("a file whose bytes changed throws CHANGED and runs no ffmpeg", () => {
  const src = clip();
  writeFileSync(join(src.root, src.rel), "other bytes");
  const ff = fakeFfmpeg();
  assert.throws(
    () => posterFor(makeTempDir("v2-poster-home-"), { ...src, size: 64 }, { ffmpeg: ff.run }),
    (e) => e.code === "CHANGED",
  );
  assert.equal(ff.calls.length, 0);
});

test("missing ffmpeg answers { none: ffmpeg-missing } and writes nothing", () => {
  const home = makeTempDir("v2-poster-home-");
  const r = posterFor(home, { ...clip(), size: 64 }, { ffmpeg: null, probe: probe(3) });
  assert.equal(r.none, "ffmpeg-missing");
  assert.equal(r.path, undefined);
  assert.equal(
    existsSync(previewDir(home)) && readdirSync(previewDir(home)).some((n) => n.endsWith(".png")),
    false,
  );
});

test("ffmpeg failure or non-PNG output answers decode-failed and caches nothing", () => {
  const home = makeTempDir("v2-poster-home-");
  const src = clip();
  const boom = () => {
    throw new Error("ffmpeg exited 1");
  };
  assert.equal(
    posterFor(home, { ...src, size: 64 }, { ffmpeg: boom, probe: probe(3) }).none,
    "decode-failed",
  );
  const junk = (args) => writeFileSync(args.at(-1), "not a png");
  assert.equal(
    posterFor(home, { ...src, size: 64 }, { ffmpeg: junk, probe: probe(3) }).none,
    "decode-failed",
  );
  assert.deepEqual(
    readdirSync(previewDir(home)).filter((n) => !n.startsWith("meta")),
    [],
  );
});

test("rejects a rel that escapes root, a bad size and a bad sha", () => {
  const home = makeTempDir("v2-poster-home-");
  const src = clip();
  const ff = fakeFfmpeg();
  assert.throws(
    () => posterFor(home, { ...src, rel: "../x.mp4", size: 64 }, { ffmpeg: ff.run }),
    /outside/,
  );
  assert.throws(() => posterFor(home, { ...src, size: 0 }, { ffmpeg: ff.run }), /size/);
  assert.throws(
    () => posterFor(home, { ...src, sha256: "X", size: 64 }, { ffmpeg: ff.run }),
    /sha256/,
  );
  assert.equal(ff.calls.length, 0);
});

test("cap eviction counts posters alongside image previews", () => {
  const home = makeTempDir("v2-poster-home-");
  const big = solid(256, 256);
  const ff = fakeFfmpeg(big);
  const src = clip();
  const poster = posterFor(home, { ...src, size: 300 }, { ffmpeg: ff.run, probe: probe(2) });
  const old = new Date(Date.now() - 60_000);
  utimesSync(poster.path, old, old);
  // An image preview made under a cap that only fits one entry evicts the older poster.
  const img = put(makeTempDir("v2-poster-img-"), "art/hero.png", solid(512, 512));
  const r = previewFor(home, { ...img, deps: [], size: 300 }, { capBytes: 1 });
  assert.ok(existsSync(r.path));
  assert.equal(existsSync(poster.path), false);
  // And a poster made under the cap evicts the older image preview.
  utimesSync(r.path, old, old);
  const p2 = posterFor(
    home,
    { ...src, size: 200 },
    { ffmpeg: ff.run, probe: probe(2), capBytes: 1 },
  );
  assert.ok(existsSync(p2.path));
  assert.equal(existsSync(r.path), false);
});
