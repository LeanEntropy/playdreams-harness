import { expect, type Page, test } from "@playwright/test";

// The effect system on its own, with a stand-in scene and a fixed frame time. The
// modules come from the Vite dev server, so this file needs `npm run dev` (the
// Playwright config starts it).

interface Log {
  /** Per frame: camera distance from its centre (px), body scale, ms given to the sim. */
  camera: number[];
  scaleX: number[];
  scaleY: number[];
  free: number[];
  flashes: number;
  /** Body scale straight after the first hit, before the next frame. */
  atHit: number;
}

async function play(page: Page, hits: Array<[number, string]>, fps = 60): Promise<Log> {
  await page.goto("/?testMode=1");
  return page.evaluate(
    async ({ hits, fps }) => {
      const path = "/src/systems/feel.ts";
      const { Feel } = await import(path);
      const log: Log = { camera: [], scaleX: [], scaleY: [], free: [], flashes: 0, atHit: 0 };
      const scene = {
        cameras: {
          main: { setPosition: (x: number, y: number) => log.camera.push(Math.hypot(x, y)) },
        },
        time: { now: 0, delayedCall: () => {} },
      };
      const body = {
        active: true,
        scaleX: 2,
        scaleY: 2,
        setScale(x: number, y: number) {
          this.scaleX = x;
          this.scaleY = y;
        },
        setTint() {
          log.flashes += 1;
          return this;
        },
        setTintMode() {
          return this;
        },
      };
      const feel = new Feel(scene);
      const queue = [...hits];
      for (let ms = 0; ms < 2000; ms += 1000 / fps) {
        scene.time.now = ms;
        while (queue[0] && queue[0][0] <= ms) {
          feel.hit(queue.shift()?.[1], body, { x: 1, y: 0 });
          log.atHit ||= body.scaleX;
        }
        log.free.push(feel.update(1000 / fps));
        log.scaleX.push(body.scaleX);
        log.scaleY.push(body.scaleY);
      }
      return log;
    },
    { hits, fps },
  );
}

test("a big hit freezes 90 ms, shakes during the freeze and comes back to rest", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const log = await play(page, [[0, "big"]]);
  const held = log.free.reduce((sum, ms) => sum + (1000 / 60 - ms), 0);
  expect(held).toBeCloseTo(90, 3);
  expect(Math.max(...log.camera.slice(0, 5))).toBeGreaterThan(3);
  expect(Math.max(...log.camera)).toBeLessThan(13 * Math.SQRT2);
  expect(log.camera.at(-1)).toBe(0);
  expect(log.atHit).toBeCloseTo(1.2, 5); // in the same frame as the flash
  // Flattened along the hit to 60%, with the area kept.
  expect(log.scaleX[0]).toBeCloseTo(1.2, 5);
  expect((log.scaleX[0] ?? 0) * (log.scaleY[0] ?? 0)).toBeCloseTo(4, 5);
  expect(log.scaleX.at(-1)).toBe(2);
  expect(log.scaleY.at(-1)).toBe(2);
});

test("quick hits do not add up", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const hits: Array<[number, string]> = [0, 50, 100, 150, 200].map((at) => [at, "normal"]);
  const log = await play(page, [...hits, [210, "small"]]);
  expect(Math.max(...log.camera)).toBeLessThan(5 * Math.SQRT2);
  expect(log.flashes).toBe(1);
  expect(log.camera.at(-1)).toBe(0);
  expect(log.scaleX.at(-1)).toBe(2);
});

test("the spring back takes the same time on a slow and a fast screen", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const settled: number[] = [];
  for (const fps of [30, 144]) {
    const log = await play(page, [[0, "normal"]], fps);
    settled.push(log.scaleX.findIndex((x, i) => i > 0 && x === 2) / fps);
  }
  expect(Math.abs((settled[0] ?? 0) - (settled[1] ?? 9))).toBeLessThan(0.06);
});

test("reduced motion: no shake, half the squash, the freeze stays", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const log = await play(page, [[0, "big"]]);
  expect(Math.max(...log.camera)).toBe(0);
  expect(log.scaleX[0]).toBeCloseTo(1.6, 5);
  expect(log.free[0]).toBe(0);
});

test("the M key switches reduced motion and the choice is remembered", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/?testMode=1");
  await page.waitForFunction(() => window.__GAME_TEST__?.renderGameToText().includes("playing"));
  await page.keyboard.press("m");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("reduced-motion"))).toBe("1");
});
