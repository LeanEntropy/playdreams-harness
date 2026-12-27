import { expect, test } from "@playwright/test";

// The impact effects on their own, with a fixed frame time. The modules come from the
// Vite dev server that the Playwright config starts.

for (const motion of ["no-preference", "reduce"] as const) {
  test(`camera shake with reduced motion "${motion}"`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: motion });
    await page.goto("/?testMode=1");
    const seen = await page.evaluate(async () => {
      const three = "/@id/three";
      const path = "/src/systems/cameraRig.ts";
      const THREE = await import(three);
      const { CameraRig } = await import(path);
      const target = new THREE.Vector3();
      const run = (hits: Array<[number, string]>): number[] => {
        const camera = new THREE.PerspectiveCamera();
        const rig = new CameraRig(camera);
        rig.snapTo(target);
        const rest = camera.position.clone();
        return Array.from({ length: 60 }, (_, frame) => {
          for (const [at, size] of hits) {
            if (at === frame) {
              rig.shake(size);
            }
          }
          rig.update(1 / 60, target);
          return camera.position.distanceTo(rest);
        });
      };
      return {
        small: run([[0, "small"]]),
        big: run([[0, "big"]]),
        many: run([0, 3, 6, 9, 12].map((at) => [at, "normal"])),
      };
    });
    const peak = (moves: number[]) => Math.max(...moves);
    for (const moves of Object.values(seen)) {
      expect(moves.at(-1)).toBeLessThan(1e-9); // back where it was
    }
    if (motion === "reduce") {
      expect(peak(seen.big)).toBeLessThan(1e-9);
      return;
    }
    expect(peak(seen.big)).toBeGreaterThan(3 * peak(seen.small));
    expect(peak(seen.many)).toBeLessThan(0.25); // 0.14 per axis: hits never add up
  });

  test(`a hit lights up the player with reduced motion "${motion}"`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: motion });
    await page.goto("/?testMode=1");
    const seen = await page.evaluate(async () => {
      const scene = "/src/render/scene.ts";
      const rules = "/src/game/sim.ts";
      const { ArenaView } = await import(scene);
      const { Simulation } = await import(rules);
      const state = new Simulation(42).state;
      const arena = new ArenaView();
      arena.build(state);
      let body: { visible: boolean; material: { emissiveIntensity: number } } | undefined;
      arena.scene.traverse((o: { geometry?: { type: string } }) => {
        if (o.geometry?.type === "CapsuleGeometry") {
          body = o as unknown as typeof body;
        }
      });
      const rest = body?.material.emissiveIntensity ?? 0;
      state.player.hitCooldown = 0.8;
      arena.flashPlayer();
      const light: number[] = [];
      let shown = true;
      let blinks = 0;
      for (let frame = 0; frame < 60; frame += 1) {
        arena.sync(state, 1 / 60);
        state.player.hitCooldown = Math.max(0, state.player.hitCooldown - 1 / 60);
        light.push(body?.material.emissiveIntensity ?? 0);
        if (body?.visible === false && shown) {
          blinks += 1;
        }
        shown = body?.visible ?? true;
      }
      return { rest, light, blinks, shown };
    });
    expect(seen.light[1]).toBeGreaterThan(seen.rest * 2);
    expect(seen.light.at(-1)).toBeCloseTo(seen.rest, 5);
    expect(seen.shown).toBe(true);
    // The flash and the blinks together stay at 3 a second.
    expect(seen.blinks).toBe(motion === "reduce" ? 0 : 2);
  });
}

test("a hit in the game never lights up the whole screen", async ({ page }) => {
  await page.goto("/?testMode=1");
  await page.waitForFunction(() => window.__GAME_TEST__?.renderGameToText().includes("playing"));
  const seen = await page.evaluate(async () => {
    const api = window.__GAME_TEST__;
    if (!api) {
      throw new Error("__GAME_TEST__ missing");
    }
    const washes = () =>
      [...document.querySelectorAll<HTMLElement>("body *:not(canvas)")].filter((node) => {
        const box = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return (
          box.width * box.height > innerWidth * innerHeight * 0.2 &&
          style.backgroundColor !== "rgba(0, 0, 0, 0)"
        );
      }).length;
    for (let step = 0; step < 400; step += 1) {
      const state = JSON.parse(api.renderGameToText());
      const find = (type: string) =>
        state.entities.find((e: { type: string }) => e.type === type) as { x: number; z: number };
      const [player, hazard] = [find("player"), find("hazard")];
      api.injectInput("stop");
      api.injectInput(hazard.x > player.x ? "right" : "left");
      api.injectInput(hazard.z > player.z ? "down" : "up");
      api.advanceTime(50);
      if (JSON.parse(api.renderGameToText()).timeLeft < state.timeLeft - 3) {
        return { hit: true, washes: washes(), errors: api.getErrors() };
      }
    }
    return { hit: false, washes: 0, errors: [] };
  });
  expect(seen).toEqual({ hit: true, washes: 0, errors: [] });
});
