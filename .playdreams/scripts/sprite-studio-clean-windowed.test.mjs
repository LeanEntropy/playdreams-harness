import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { listFrames } from "./jen-frames-ffmpeg.mjs";
import { DEFAULT_KEY } from "./jen-frames-matte.mjs";
import { decodeAll, decodeOne, processFrames, writeSequence } from "./jen-video-to-frames.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { cleanWindowed } from "./sprite-studio-clean-windowed.mjs";
import { writeFrameFolder } from "./sprite-studio-fixture.mjs";

// An 8x8 opaque-green frame — enough for the pipeline to run, no disk needed.
function synthFrame() {
  const data = Buffer.alloc(8 * 8 * 4);
  for (let i = 0; i < 8 * 8; i++) {
    data[i * 4 + 1] = 200;
    data[i * 4 + 3] = 255;
  }
  return { data, width: 8, height: 8 };
}

test("windowed clean is byte-identical to a whole-clip pass, over even and uneven windows", () => {
  // Transparent ground exercises the letterbox crop UNION (the body moves, so
  // per-frame boxes differ); magenta ground exercises the chroma key.
  for (const ground of [undefined, [255, 0, 255, 255]]) {
    const src = writeFrameFolder(makeTempDir("ss-cw-src-"), 6, { size: 48, ground });
    const paths = listFrames(src);
    const cleaner = { keepAll: false, maxdim: 260, autocrop: true, key: DEFAULT_KEY };
    const whole = makeTempDir("ss-cw-whole-");
    writeSequence(whole, processFrames(decodeAll(paths), cleaner));
    for (const window of [4, 100]) {
      const win = makeTempDir("ss-cw-win-");
      const { cleanCount } = cleanWindowed(paths, {
        decode: decodeOne,
        outDir: win,
        options: cleaner,
        window,
      });
      assert.equal(cleanCount, 6);
      const a = listFrames(whole);
      const b = listFrames(win);
      assert.deepEqual(
        a.map((p) => basename(p)),
        b.map((p) => basename(p)),
      );
      for (let i = 0; i < a.length; i++)
        assert.ok(
          readFileSync(a[i]).equals(readFileSync(b[i])),
          `ground ${ground} window ${window}: frame ${i + 1} bytes differ`,
        );
    }
  }
});

test("a long clip never holds more than one window of decoded frames", () => {
  const N = 120;
  const WIN = 16;
  const paths = Array.from({ length: N }, (_, i) => `frame-${i}`);
  let live = 0;
  let peak = 0;
  const decode = () => {
    live += 1;
    peak = Math.max(peak, live);
    return synthFrame();
  };
  const release = () => {
    live -= 1;
  };
  const { cleanCount } = cleanWindowed(paths, {
    decode,
    release,
    outDir: makeTempDir("ss-cw-peak-"),
    options: { key: DEFAULT_KEY },
    window: WIN,
  });
  assert.equal(cleanCount, N);
  assert.ok(peak <= WIN, `peak ${peak} exceeded the window ${WIN}`);
  assert.ok(peak <= N - 1, `peak ${peak} means the whole clip was resident at once`);
  assert.equal(live, 0, "every decoded frame was released");
});

test("progress is monotonic and ends exactly at the frame count", () => {
  const src = writeFrameFolder(makeTempDir("ss-cw-prog-"), 10, { size: 32 });
  const seen = [];
  cleanWindowed(listFrames(src), {
    decode: decodeOne,
    outDir: makeTempDir("ss-cw-prog-out-"),
    options: { key: DEFAULT_KEY },
    window: 4,
    onProgress: (p) => seen.push(p),
  });
  assert.ok(seen.length > 0, "progress was reported");
  for (let i = 1; i < seen.length; i++)
    assert.ok(seen[i].clean >= seen[i - 1].clean, "clean never goes backwards");
  assert.ok(
    seen.every((p) => p.raw === 10 && p.total === 10),
    "raw and total stay at the frame count",
  );
  assert.equal(seen.at(-1).clean, 10, "clean ends exactly at the frame count");
});

test("with autocrop off no crop pass runs and the frames still write", () => {
  const src = writeFrameFolder(makeTempDir("ss-cw-nocrop-"), 4, { size: 24 });
  const out = makeTempDir("ss-cw-nocrop-out-");
  let decodes = 0;
  const decode = (p) => {
    decodes += 1;
    return decodeOne(p);
  };
  const { cleanCount } = cleanWindowed(listFrames(src), {
    decode,
    outDir: out,
    options: { key: DEFAULT_KEY, autocrop: false },
    window: 2,
  });
  assert.equal(cleanCount, 4);
  assert.equal(decodes, 4, "autocrop off skips the measure pass, so each frame decodes once");
  assert.equal(listFrames(out).length, 4);
});

// I224 on the windowed path: re-cleaning into an existing sequence keeps the `.import` sidecars
// (the UIDs scenes reference) of frames it rewrites, and clears only the stale tail past the count.
test("windowed re-clean keeps rewritten frames' sidecars and clears the stale tail", () => {
  const out = makeTempDir("ss-cw-uid-");
  for (let i = 1; i <= 5; i++) {
    const n = String(i).padStart(3, "0");
    writeFileSync(join(out, `f_${n}.png`), "old");
    writeFileSync(join(out, `f_${n}.png.import`), `uid="uid://frame${i}"`);
  }
  const paths = ["a", "b", "c"];
  cleanWindowed(paths, {
    decode: synthFrame,
    outDir: out,
    options: { autocrop: false },
    window: 2,
  });
  for (let i = 1; i <= 3; i++)
    assert.equal(
      readFileSync(join(out, `f_00${i}.png.import`), "utf8"),
      `uid="uid://frame${i}"`,
      `frame ${i}'s sidecar (its UID) must survive the rewrite`,
    );
  for (const i of [4, 5]) {
    assert.equal(existsSync(join(out, `f_00${i}.png`)), false, `stale frame ${i} must be cleared`);
    assert.equal(existsSync(join(out, `f_00${i}.png.import`)), false);
  }
});
