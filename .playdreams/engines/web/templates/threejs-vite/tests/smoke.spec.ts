import { expect, type Page, test } from "@playwright/test";
import { PNG } from "pngjs";

// The smoke suite drives the game ONLY through window.__GAME_TEST__, so it is
// framework-agnostic and deterministic. Both Playwright projects (desktop +
// touch phone) run every test. Determinism is guaranteed by ?testMode=1, which
// stops RAF from stepping the sim — advanceTime is the only clock. Entities are
// positioned on the (x, z) ground plane; y (up) is a render concern only.

interface Entity {
  type: string;
  x: number;
  z: number;
}
interface GameText {
  frame: number;
  mode: string;
  score: number;
  target: number;
  timeLeft: number;
  seed: number;
  entities: Entity[];
}

function must<T>(value: T | undefined, message: string): T {
  if (value === undefined) {
    throw new Error(message);
  }
  return value;
}

async function waitReady(page: Page): Promise<void> {
  await expect(page.locator("#game-canvas")).toBeVisible();
  await page.waitForFunction(() => {
    const api = window.__GAME_TEST__;
    if (!api) {
      return false;
    }
    try {
      return JSON.parse(api.renderGameToText()).mode === "playing";
    } catch {
      return false;
    }
  });
}

async function read(page: Page): Promise<GameText> {
  const json = await page.evaluate(() => {
    const api = window.__GAME_TEST__;
    if (!api) {
      throw new Error("__GAME_TEST__ missing");
    }
    return api.renderGameToText();
  });
  return JSON.parse(json) as GameText;
}

async function inject(page: Page, action: string): Promise<void> {
  await page.evaluate((a) => window.__GAME_TEST__?.injectInput(a), action);
}

async function advance(page: Page, ms: number): Promise<void> {
  await page.evaluate((m) => window.__GAME_TEST__?.advanceTime(m), ms);
}

function player(state: GameText): Entity {
  return must(
    state.entities.find((e) => e.type === "player"),
    "no player entity",
  );
}

// Screenshot the canvas ELEMENT (not the page) and check it is not a flat frame.
// preserveDrawingBuffer:true (renderer.ts) makes the WebGL buffer readable here.
async function canvasNonBlank(page: Page): Promise<boolean> {
  const buffer = await page.locator("#game-canvas").screenshot();
  const png = PNG.sync.read(buffer);
  const total = png.width * png.height;
  const stride = Math.max(1, Math.floor(total / 4096));
  let min = 255;
  let max = 0;
  const buckets = new Set<string>();
  for (let pixel = 0; pixel < total; pixel += stride) {
    const offset = pixel * 4;
    const r = png.data[offset] ?? 0;
    const g = png.data[offset + 1] ?? 0;
    const b = png.data[offset + 2] ?? 0;
    min = Math.min(min, r, g, b);
    max = Math.max(max, r, g, b);
    buckets.add(`${r >> 4},${g >> 4},${b >> 4}`);
  }
  return max - min > 8 || buckets.size > 4;
}

test("boots clean and renders a non-blank canvas", async ({ page }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
  page.on("pageerror", (e) => pageErrors.push(e.message));

  await page.goto("/?testMode=1");
  await waitReady(page);
  await page.waitForTimeout(100);

  const state = await read(page);
  expect(state.mode).toBe("playing");
  expect(state.seed).toBe(42);
  expect(state.entities.some((e) => e.type === "pickup")).toBe(true);
  expect(state.entities.some((e) => e.type === "hazard")).toBe(true);

  expect(await canvasNonBlank(page)).toBe(true);

  const trapped = await page.evaluate(() => window.__GAME_TEST__?.getErrors() ?? []);
  expect(trapped).toEqual([]);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("advanceTime progresses the fixed-step frame", async ({ page }) => {
  await page.goto("/?testMode=1");
  await waitReady(page);

  const before = await read(page);
  await advance(page, 1000);
  const after = await read(page);

  // 1000ms at 60Hz is ~60 steps; assert real progress without over-fitting.
  expect(after.frame).toBeGreaterThan(before.frame + 50);
});

test("injectInput steers the player", async ({ page }) => {
  await page.goto("/?testMode=1");
  await waitReady(page);

  const start = player(await read(page));
  await inject(page, "right");
  await advance(page, 500);
  const moved = player(await read(page));

  expect(moved.x).toBeGreaterThan(start.x + 0.3);
});

test("collecting a pickup increases the score", async ({ page }) => {
  await page.goto("/?testMode=1");
  await waitReady(page);

  const initial = await read(page);
  let collected = false;

  for (let step = 0; step < 60 && !collected; step += 1) {
    const state = await read(page);
    if (state.score > initial.score) {
      collected = true;
      break;
    }
    const p = player(state);
    const pickups = state.entities.filter((e) => e.type === "pickup");
    if (pickups.length === 0) {
      break;
    }
    let target = must(pickups[0], "pickup vanished");
    let best = Number.POSITIVE_INFINITY;
    for (const pickup of pickups) {
      const d = (pickup.x - p.x) ** 2 + (pickup.z - p.z) ** 2;
      if (d < best) {
        best = d;
        target = pickup;
      }
    }
    await inject(page, "stop");
    if (target.x > p.x + 0.2) {
      await inject(page, "right");
    } else if (target.x < p.x - 0.2) {
      await inject(page, "left");
    }
    if (target.z > p.z + 0.2) {
      await inject(page, "down");
    } else if (target.z < p.z - 0.2) {
      await inject(page, "up");
    }
    await advance(page, 150);
  }

  expect(collected).toBe(true);
  expect((await read(page)).score).toBeGreaterThan(initial.score);
});

test("identical seed + inputs are byte-for-byte deterministic", async ({ page }) => {
  const run = async (): Promise<GameText> => {
    await page.goto("/?testMode=1&seed=7");
    await waitReady(page);
    const sequence: Array<[string, number]> = [
      ["right", 320],
      ["down", 280],
      ["stop", 160],
      ["up", 240],
      ["left", 300],
    ];
    for (const [action, ms] of sequence) {
      await inject(page, action);
      await advance(page, ms);
    }
    return read(page);
  };

  const first = await run();
  const second = await run();

  expect(first.seed).toBe(7);
  expect(first.frame).toBeGreaterThan(50); // the sequence really ran
  expect(JSON.stringify(second)).toBe(JSON.stringify(first));
});
