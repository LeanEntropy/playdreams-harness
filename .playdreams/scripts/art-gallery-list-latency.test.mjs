// Gallery latency guard: a warm Gallery request does no per-item file I/O. Counted, never timed:
// every fs call naming a clip (or its sidecars) is recorded while the request runs.
//   - a list after the host warm-up (art-gallery-warm.mjs) and a repeat list touch no clip path
//     and never probe one (ffprobe seam counted)
//   - a cached poster, and a clip whose census no longer matches, are hashed at most once per file
//     identity (art-file-sha.mjs): re-requesting the poster or re-opening the clip reads no bytes
import assert from "node:assert/strict";
import { utimesSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { setPosterSeams } from "./art-gallery-item-media.mjs";
import {
  fact,
  factStats,
  resetFacts,
  setFactSeams,
  settleFacts,
} from "./art-gallery-list-facts.mjs";
import { startGalleryWarm } from "./art-gallery-warm.mjs";
import { refreshArt } from "./art-registry-refresh.mjs";
import { call, gitScene, makeRepo, png } from "./lib/art-gallery-testkit.mjs";

const fsc = createRequire(import.meta.url)("node:fs");
const WATCHED = [
  "statSync",
  "lstatSync",
  "realpathSync",
  "openSync",
  "readFileSync",
  "existsSync",
  "createReadStream",
];
const CLIP = /[\\/]art[\\/]clip\d+\.mp4/;

/** Run fn with every watched fs call recorded; returns the clip paths touched. */
async function touches(fn) {
  const seen = [];
  const saved = Object.fromEntries(WATCHED.map((k) => [k, fsc[k]]));
  const savedNative = fsc.realpathSync.native;
  const note = (k, p) => {
    if (CLIP.test(String(p ?? ""))) seen.push(`${k} ${String(p).split(/[\\/]/).pop()}`);
  };
  const spy =
    (k, real) =>
    (p, ...rest) => {
      note(k, p);
      return real(p, ...rest);
    };
  for (const k of WATCHED) fsc[k] = Object.assign(spy(k, saved[k]), saved[k]);
  fsc.realpathSync.native = spy("realpath.native", savedNative);
  syncBuiltinESMExports();
  try {
    await fn();
  } finally {
    Object.assign(fsc, saved);
    fsc.realpathSync.native = savedNative;
    syncBuiltinESMExports();
  }
  return seen;
}

// Bytes only matter as distinct content; no moov box, so only the seams can answer metadata.
const clip = (i) => Buffer.from(`clip-${i}-`.repeat(64 + i));
const files = (n) =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`art/clip${i}.mp4`, clip(i)]));

test("a list after the warm-up, and a repeat list, touch no clip and probe none", async () => {
  resetFacts();
  const probes = [];
  setPosterSeams({ ffmpeg: null, probe: (abs) => void probes.push(abs) ?? null });
  const { repoRoot, ctx } = makeRepo("gal-latency-", { ...files(12), "art/hero.png": png(4) });
  refreshArt(repoRoot, { budgetMs: 20000 });
  const warm = startGalleryWarm(repoRoot, { everyMs: 60_000 });
  try {
    assert.ok(warm.pass() >= 13, "one warm task per record");
    settleFacts();
    let list;
    const first = await touches(async () => {
      list = await call(ctx, "GET", "gallery?versions=1&offset=0&limit=60");
    });
    assert.equal(list.status, 200);
    assert.equal(list.json.items.filter((x) => x.kind === "video").length, 12);
    assert.deepEqual(first, [], "the first list after the warm-up reads no clip");
    const again = await touches(() => call(ctx, "GET", "gallery?versions=1&kind=video&limit=60"));
    assert.deepEqual(again, [], "a filtered repeat list reads no clip");
    assert.equal(probes.length, 0, "a list never probes a clip");
  } finally {
    warm.stop();
    setPosterSeams(null);
  }
});

test("a cached poster and a re-opened clip are hashed once per file identity", async () => {
  resetFacts();
  const made = [];
  const ffmpeg = (args) => {
    made.push(args);
    fsc.writeFileSync(args.at(-1), png(9, 4, 4));
  };
  const probed = { codec: "h264", width: 8, height: 8, durationSec: 2, fps: 8, frameCount: 16 };
  setPosterSeams({ ffmpeg, probe: () => probed }); // metadata cached by sha after the first probe
  try {
    const s = await gitScene("gal-latency-poster-", files(2));
    const ctx = s.ctxFor(s.home);
    const list = await call(ctx, "GET", "gallery?versions=1&kind=video");
    const it = list.json.items.find((x) => x.path === "art/clip0.mp4");
    // The census no longer matches the clip: the routes must hash it before trusting it.
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(s.home, "art/clip0.mp4"), later, later);
    const url = `gallery/preview/${it.pathId}/${it.sha256}?s=64&r=${it.rev}`;
    assert.equal((await call(ctx, "GET", url)).status, 200);
    assert.equal(made.length, 1, "one ffmpeg run");
    const poster = await touches(async () =>
      assert.equal((await call(ctx, "GET", url)).status, 200),
    );
    assert.equal(made.length, 1, "the cached poster needs no ffmpeg");
    const reads = (seen) =>
      seen.filter((x) => /^(openSync|readFileSync|createReadStream) /.test(x));
    assert.deepEqual(reads(poster), [], "the cached poster reads no clip bytes");
    assert.equal((await call(ctx, "GET", `gallery/item/${it.artId}`)).status, 200);
    const reopen = await touches(async () => {
      const r = await call(ctx, "GET", `gallery/item/${it.artId}`);
      assert.equal(r.json.changed, false);
    });
    assert.deepEqual(reads(reopen), [], "re-opening the clip does not hash it again");
  } finally {
    setPosterSeams(null);
  }
});

test("facts: a known fact answers at once; an aged one revalidates in the background", async () => {
  resetFacts();
  let clock = 0;
  const ticks = [];
  setFactSeams({ now: () => clock, defer: (fn) => ticks.push(fn) });
  let truth = "a";
  const read = () => fact("k", () => truth);
  assert.equal(read(), "a");
  truth = "b";
  assert.equal(read(), "a", "fresh: the memo answers, nothing queued");
  assert.equal(factStats().queued, 0);
  clock += 10_000;
  assert.equal(read(), "a", "aged: still answered at once");
  assert.equal(factStats().queued, 1, "one background revalidation");
  read();
  assert.equal(factStats().queued, 1, "deduped");
  while (ticks.length) ticks.shift()();
  assert.equal(read(), "b", "the next read sees the revalidated value");
  resetFacts();
});
