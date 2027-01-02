// The host's background art scan (plan 2026-11-20 R1): it finishes a large tree with no page
// polls, says how far along it is, prunes engine build output, and says why when it cannot go on.
import assert from "node:assert/strict";
import * as nodeFs from "node:fs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadIndex } from "./art-registry.mjs";
import { startBackgroundScan } from "./art-registry-background.mjs";
import { scanLockPath } from "./art-registry-refresh.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

const png = (n) => encodePng({ width: 1, height: 1, data: Buffer.from([n & 255, n >> 8, 7, 255]) });
function put(root, rel, buf) {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), buf);
}
function repo() {
  const root = makeTempDir("r1-bg-");
  put(root, ".playdreams/config.json", Buffer.from('{"gameDir":"Game","gameDirMode":"subdir"}'));
  return root;
}
/** Real timers, counted: `live()` is how many are scheduled and not yet fired or cleared. */
function timers() {
  const open = new Set();
  return {
    setTimer: (fn, ms) => {
      const t = setTimeout(() => {
        open.delete(t);
        fn();
      }, ms);
      open.add(t);
      return t;
    },
    clearTimer: (t) => {
      clearTimeout(t);
      open.delete(t);
    },
    live: () => open.size,
  };
}
const tick = () => {
  let t = 0;
  return () => t++;
};

test("a 2,000-directory tree completes with no page polls; progress rises to N/N; the loop stops", async () => {
  const root = repo();
  for (let a = 0; a < 40; a++)
    for (let b = 0; b < 50; b++) {
      const dir = join(root, "Game", "art", `a${a}`, `b${b}`);
      mkdirSync(dir, { recursive: true });
      if (b % 10 === 0) writeFileSync(join(dir, "f.png"), png(a * 50 + b));
    }
  const t = timers();
  const seen = [];
  const bg = startBackgroundScan(root, {
    everyMs: 1,
    budgetMs: 60,
    scanOpts: { now: tick() },
    setTimer: t.setTimer,
    clearTimer: t.clearTimer,
    unref: false,
    onPass: (s) => seen.push(s),
  });
  const last = await bg.done;
  assert.equal(last.complete, true);
  assert.ok(seen.length > 5, `resumed across passes (${seen.length})`);
  assert.equal(t.live(), 0, "no timer left after complete");
  assert.equal(bg.active(), false);
  // Every pass reports numbers; within the first generation they never go down.
  for (const s of seen) assert.ok(s.progress, "every pass carries progress");
  for (let i = 1; i < seen.length; i++) {
    const [p, q] = [seen[i - 1].progress, seen[i].progress];
    assert.ok(q.dirsDone >= p.dirsDone && q.dirsKnown >= p.dirsKnown, `pass ${i} went down`);
  }
  const p = last.progress;
  assert.equal(p.dirsDone, p.dirsKnown);
  assert.equal(p.filesDone, p.filesKnown);
  assert.ok(p.dirsKnown >= 2000, `every directory counted (${p.dirsKnown})`);
  const live = [...loadIndex(root).records.values()].filter((r) => !r.supersededBy);
  assert.equal(live.length, 200);
});

test("an android/build tree under a Godot res:// is never queued; .gradle and intermediates neither", async () => {
  const root = repo();
  put(root, "Game/project.godot", Buffer.from("config_version=5\n"));
  put(root, "Game/art/hero.png", png(1));
  put(root, "Game/android/build/res/icon.png", png(2));
  put(root, "Game/android/build/build/intermediates/x/y.png", png(3));
  put(root, "Game/addons/plug/.gradle/z.png", png(4));
  put(root, "Game/addons/plug/intermediates/w.png", png(5));
  const touched = [];
  const spy = {
    ...nodeFs,
    readdirSync: (p, o) => {
      touched.push(String(p).replace(/\\/g, "/"));
      return nodeFs.readdirSync(p, o);
    },
    statSync: (p, o) => {
      touched.push(String(p).replace(/\\/g, "/"));
      return nodeFs.statSync(p, o);
    },
  };
  const t = timers();
  const bg = startBackgroundScan(root, {
    everyMs: 1,
    scanOpts: { fsLike: spy },
    setTimer: t.setTimer,
    clearTimer: t.clearTimer,
    unref: false,
  });
  assert.equal((await bg.done).complete, true);
  const bad = touched.filter((p) => /android\/build|\/\.gradle|\/intermediates/.test(p));
  assert.deepEqual(bad, []);
  const paths = [...loadIndex(root).records.values()].map((r) => r.file.path);
  assert.deepEqual(paths, ["Game/art/hero.png"]);
  assert.equal(t.live(), 0);
});

test("a scan lock held by another process gives `stalled` with a reason, never endless scanning", async () => {
  const root = repo();
  put(root, "Game/art/hero.png", png(1));
  const lock = scanLockPath(root);
  put(
    root,
    lock.slice(root.length + 1),
    Buffer.from(JSON.stringify({ pid: 999999, at: Date.now(), token: "x" })),
  );
  const t = timers();
  const seen = [];
  let bg = null;
  const stalled = new Promise((resolve) => {
    bg = startBackgroundScan(root, {
      everyMs: 1,
      setTimer: t.setTimer,
      clearTimer: t.clearTimer,
      unref: false,
      onPass: (s) => {
        seen.push(s);
        if (s.stalled) resolve(s);
      },
    });
  });
  const s = await stalled;
  assert.equal(s.complete, false);
  assert.equal(s.error, "LOCK_BUSY");
  assert.match(s.reason, /another .* scanning/);
  assert.equal(seen[0].stalled, undefined, "one busy pass is not yet stalled");
  assert.ok(seen.length >= 2);
  bg.stop();
  assert.equal(await bg.done, null);
  assert.equal(t.live(), 0, "stop leaves no timer");
  assert.equal(bg.active(), false);
});

test("stop before the first pass runs nothing and leaves no timer", async () => {
  const root = repo();
  const t = timers();
  let passes = 0;
  const bg = startBackgroundScan(root, {
    everyMs: 1,
    setTimer: t.setTimer,
    clearTimer: t.clearTimer,
    unref: false,
    onPass: () => passes++,
  });
  bg.stop();
  assert.equal(await bg.done, null);
  assert.equal(passes, 0);
  assert.equal(t.live(), 0);
});
