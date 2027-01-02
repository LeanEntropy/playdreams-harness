import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { previewDir, previewFor, previewKey } from "./art-preview-cache.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");

function gradient(w, h) {
  const data = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = i % 256;
    data[i * 4 + 1] = (i * 7) % 256;
    data[i * 4 + 2] = 128;
    data[i * 4 + 3] = 255;
  }
  return encodePng({ width: w, height: h, data });
}

function put(root, rel, body) {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), body);
  return { root, rel, sha256: sha(body) };
}

// Counts renames into the preview dir (one rename = one entry made).
function spyFs() {
  const made = [];
  return {
    made,
    fsLike: {
      ...nodeFs,
      renameSync(a, b) {
        made.push(b);
        return nodeFs.renameSync(a, b);
      },
    },
  };
}

test("previewKey: content-keyed; moves with a member, size; ignores dep order and rel", () => {
  const k = previewKey("a", [], 128);
  assert.match(k, /^[0-9a-f]{64}$/);
  assert.equal(k, previewKey("a", undefined, 128));
  assert.notEqual(k, previewKey("a", [], 256));
  assert.notEqual(k, previewKey("b", [], 128));
  const set = [
    { rel: "s/1.png", sha256: "m1" },
    { rel: "s/2.png", sha256: "m2" },
  ];
  const key = previewKey("a", set, 128);
  assert.equal(key, previewKey("a", [...set].reverse(), 128));
  assert.equal(key, previewKey("a", [{ rel: "x/1.png", sha256: "m1" }, set[1]], 128));
  assert.notEqual(key, previewKey("a", [set[0], { rel: "s/2.png", sha256: "m2b" }], 128));
  assert.notEqual(key, k);
});

test("identical bytes in 5 checkouts make one entry, made once", () => {
  const home = makeTempDir("art-prev-home-");
  const body = gradient(64, 32);
  const spy = spyFs();
  const paths = new Set();
  for (let i = 0; i < 5; i++) {
    const src = put(makeTempDir(`art-prev-wt${i}-`), "art/hero.png", body);
    const r = previewFor(home, { ...src, deps: [], size: 16 }, { fsLike: spy.fsLike });
    assert.equal(r.mime, "image/png");
    paths.add(r.path);
  }
  assert.equal(paths.size, 1);
  assert.equal(spy.made.length, 1);
  assert.deepEqual(readdirSync(previewDir(home)), [`${previewKey(sha(body), [], 16)}.png`]);
  const img = decodePng(readFileSync([...paths][0]));
  assert.deepEqual([img.width, img.height], [16, 8]);
});

test("box-filter downscale averages pixels", () => {
  const home = makeTempDir("art-prev-box-");
  const data = Buffer.alloc(4 * 2 * 4);
  for (let i = 0; i < 8; i++) data.set(i % 2 ? [0, 0, 0, 255] : [200, 100, 50, 255], i * 4);
  const src = put(makeTempDir("art-prev-src-"), "a.png", encodePng({ width: 4, height: 2, data }));
  const img = decodePng(readFileSync(previewFor(home, { ...src, deps: [], size: 2 }).path));
  assert.deepEqual([img.width, img.height], [2, 1]);
  assert.deepEqual([...img.data.subarray(0, 4)], [100, 50, 25, 255]);
});

test("rejected PNG variants, non-PNG files and already-small images answer raw", () => {
  const home = makeTempDir("art-prev-raw-");
  const wt = makeTempDir("art-prev-rawsrc-");
  const big = gradient(32, 32);
  const interlaced = Buffer.from(big);
  interlaced[8 + 8 + 12] = 1; // IHDR interlace byte
  const sixteenBit = Buffer.from(big);
  sixteenBit[8 + 8 + 8] = 16; // IHDR bit depth
  const cases = {
    "a.png": interlaced,
    "b.png": sixteenBit,
    "c.png": Buffer.from("not a png at all"),
    "d.jpg": Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    "e.webp": Buffer.from("RIFF0000WEBP"),
    "f.svg": Buffer.from("<svg/>"),
    "g.png": gradient(8, 8),
  };
  for (const [rel, body] of Object.entries(cases))
    assert.deepEqual(previewFor(home, { ...put(wt, rel, body), deps: [], size: 16 }), {
      raw: true,
    });
  assert.equal(existsSync(previewDir(home)) ? readdirSync(previewDir(home)).length : 0, 0);
});

test("changed file bytes are refused with CHANGED", () => {
  const home = makeTempDir("art-prev-chg-");
  const src = put(makeTempDir("art-prev-chgsrc-"), "a.png", gradient(32, 32));
  writeFileSync(join(src.root, src.rel), gradient(33, 32));
  assert.throws(() => previewFor(home, { ...src, deps: [], size: 8 }), { code: "CHANGED" });
});

test("atomic write: a failed rename leaves no entry and no temp file", () => {
  const home = makeTempDir("art-prev-atomic-");
  const src = put(makeTempDir("art-prev-atomsrc-"), "a.png", gradient(32, 32));
  const fsLike = {
    ...nodeFs,
    renameSync() {
      throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    },
  };
  assert.throws(() => previewFor(home, { ...src, deps: [], size: 8 }, { fsLike }), /disk full/);
  assert.deepEqual(readdirSync(previewDir(home)), []);
  const ok = previewFor(home, { ...src, deps: [], size: 8 });
  assert.deepEqual(readdirSync(previewDir(home)), [ok.path.split(/[\\/]/).pop()]);
});

test("size cap evicts the oldest-accessed entries first", () => {
  const home = makeTempDir("art-prev-cap-");
  const wt = makeTempDir("art-prev-capsrc-");
  const srcs = [0, 1, 2].map((i) => put(wt, `a${i}.png`, gradient(40 + i, 40)));
  let t = 1_700_000_000_000;
  const now = () => (t += 10_000);
  const one = previewFor(home, { ...srcs[0], deps: [], size: 32 }, { now });
  const entry = readFileSync(one.path).length;
  const capBytes = entry * 2 + Math.floor(entry / 2);
  const opts = { now, capBytes };
  previewFor(home, { ...srcs[1], deps: [], size: 32 }, opts);
  previewFor(home, { ...srcs[0], deps: [], size: 32 }, opts); // a hit: a0 is now newest
  const third = previewFor(home, { ...srcs[2], deps: [], size: 32 }, opts);
  const left = readdirSync(previewDir(home)).sort();
  const want = [previewKey(srcs[0].sha256, [], 32), previewKey(srcs[2].sha256, [], 32)];
  assert.deepEqual(left, want.map((k) => `${k}.png`).sort());
  assert.ok(existsSync(third.path));
});

test("removing a worktree removes no entry", () => {
  const home = makeTempDir("art-prev-rm-");
  const body = gradient(32, 32);
  const a = put(makeTempDir("art-prev-rma-"), "x.png", body);
  const b = put(makeTempDir("art-prev-rmb-"), "x.png", body);
  const spy = spyFs();
  const first = previewFor(home, { ...a, deps: [], size: 8 }, { fsLike: spy.fsLike });
  rmSync(a.root, { recursive: true, force: true });
  assert.ok(existsSync(first.path));
  assert.equal(
    previewFor(home, { ...b, deps: [], size: 8 }, { fsLike: spy.fsLike }).path,
    first.path,
  );
  assert.equal(spy.made.length, 1);
});

test("a set card's entry moves when a member changes", () => {
  const home = makeTempDir("art-prev-set-");
  const src = put(makeTempDir("art-prev-setsrc-"), "s/1.png", gradient(32, 32));
  const deps = [{ rel: "s/2.png", sha256: "m2" }];
  const p1 = previewFor(home, { ...src, deps, size: 8 }).path;
  const p2 = previewFor(home, { ...src, deps: [{ rel: "s/2.png", sha256: "m2b" }], size: 8 }).path;
  assert.notEqual(p1, p2);
  assert.equal(readdirSync(previewDir(home)).length, 2);
});

test("bad size or sha256 is refused", () => {
  const home = makeTempDir("art-prev-bad-");
  const src = put(makeTempDir("art-prev-badsrc-"), "a.png", gradient(32, 32));
  assert.throws(() => previewFor(home, { ...src, deps: [], size: 0 }), /size/);
  assert.throws(() => previewFor(home, { ...src, deps: [], size: 1.5 }), /size/);
  assert.throws(() => previewFor(home, { ...src, sha256: "../x", deps: [], size: 8 }), /sha256/);
});
