// The accept check of the web lane: the exact folder a build produced, served from a subfolder, is
// PLAYED in a browser with real key presses until the score rises. Both templates, PWA on and off.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HARNESS_ROOT } from "../paths.mjs";
import { launchGameTestPage, loadPlaywright } from "../web-run-util.mjs";
import { spawnSync } from "./env-child.mjs";
import { listBuilds } from "./js-release-builds.mjs";
import { compareSite } from "./js-release-manifest.mjs";
import { serveFolder } from "./js-release-serve.mjs";
import { smokeSite } from "./js-release-smoke.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";
import { browserSkip, findWebModules, makeWebWorkspace, until } from "./web-lab-testkit.mjs";

const modules = findWebModules();
const opts = { skip: await browserSkip(modules), timeout: 300_000 };
const playwrightDir = modules && join(modules, "..");

function cli(root, ...args) {
  const script = join(HARNESS_ROOT, ".playdreams/scripts/web-release.mjs");
  const r = spawnSync(process.execPath, [script, ...args, "--id", "my-game", "--root", root], {
    encoding: "utf8",
    env: spawnEnvForTests(),
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

/** Play live, in real time: steer to the nearest pickup with the arrow keys until the score rises. */
async function playUntilScore({ page, renderGameToText }) {
  // The 3D game moves on x and z, the 2D one on x and y.
  const read = async () => {
    const s = await renderGameToText();
    return { ...s, entities: s.entities.map((e) => ({ ...e, y: e.y ?? e.z })) };
  };
  let held = null;
  const hold = async (key) => {
    if (key === held) return;
    if (held) await page.keyboard.up(held);
    if (key) await page.keyboard.down(key);
    held = key;
  };
  const player = (s) => s.entities.find((e) => e.type === "player");
  const start = player(await read());
  await hold("ArrowUp");
  // Which way "up" runs differs between the 2D and the 3D game.
  const moved = await until(async () => player(await read()).y - start.y);
  assert.ok(moved, "a key press moves the player");
  let s = await read();
  const end = Date.now() + 60_000;
  while (s.score === 0 && Date.now() < end) {
    if (s.mode !== "playing") await page.keyboard.press("r");
    const me = player(s);
    const far = (e) => Math.hypot(e.x - me.x, e.y - me.y);
    const goal = s.entities.filter((e) => e.type === "pickup").sort((a, b) => far(a) - far(b))[0];
    if (goal) {
      const [dx, dy] = [goal.x - me.x, goal.y - me.y];
      const vertical = dy > 0 === moved > 0 ? "ArrowUp" : "ArrowDown";
      const across = dx > 0 ? "ArrowRight" : "ArrowLeft";
      await hold(Math.abs(dx) > Math.abs(dy) ? across : vertical);
    }
    await page.waitForTimeout(30);
    s = await read();
  }
  await hold(null);
  return s;
}

for (const framework of ["phaser", "three"])
  for (const pwa of [false, true])
    test(
      `BROWSER: ${framework}, PWA ${pwa ? "on" : "off"}: the built folder plays from a subfolder`,
      opts,
      async () => {
        const { root } = makeWebWorkspace(framework);
        assert.equal(cli(root, "init").code, 0);
        const file = join(root, "release/my-game/release.json");
        const config = JSON.parse(readFileSync(file, "utf8"));
        config.web.pwa = pwa;
        writeFileSync(file, JSON.stringify(config));
        const built = cli(root, "build");
        assert.equal(built.code, 0, built.out);
        const smoke = cli(root, "smoke");
        assert.equal(smoke.code, 0, smoke.out);
        assert.match(smoke.out, /PASS: 3 of 3 .*\/play\/my-game\//);

        const [folder] = listBuilds(join(root, "release/my-game"), "web");
        const server = await serveFolder({ dir: join(folder, "site"), base: "/games/sub/" });
        let gp;
        try {
          gp = await launchGameTestPage({
            playwright: loadPlaywright(playwrightDir),
            url: server.url,
          });
          await gp.page.goto(server.url); // without testMode: the game a player gets
          await gp.page.waitForFunction(() => !!window.__GAME_TEST__);
          assert.ok((await playUntilScore(gp)).score > 0, "the score rises");
          assert.deepEqual([gp.consoleErrors, gp.pageErrors, await gp.getErrors()], [[], [], []]);
        } finally {
          await gp?.close();
          await server.close();
        }
        const { files } = JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8"));
        assert.deepEqual(compareSite(join(folder, "site"), files), [], "playing changed nothing");
      },
    );

const API = `let frame = 0;
window.__GAME_TEST__ = { renderGameToText: () => JSON.stringify({ frame }), advanceTime: () => { frame++; }, injectInput() {}, setSeed() {}, getErrors: () => [] };`;
function page({ draw = "", script = API, body = "" }) {
  const dir = makeTempDir("jssmoke-");
  mkdirSync(join(dir, "a"));
  writeFileSync(
    join(dir, "index.html"),
    `<!doctype html><body>${body}<canvas width="300" height="200"></canvas><script>${script}
const g = document.querySelector("canvas").getContext("2d"); ${draw}</script></body>`,
  );
  return dir;
}
const smoke = (site) => smokeSite({ site, id: "x", base: "./", playwrightDir });
const failed = (r) => r.passes.filter((p) => !p.ok).map((p) => `${p.name}: ${p.why}`);
const DRAW =
  'for (let i = 0; i < 9; i++) { g.fillStyle = "hsl(" + i * 40 + " 90% 50%)"; g.fillRect(i * 33, 0, 33, 200); }';

test(
  "BROWSER: the smoke refuses a blank canvas, even under a colourful overlay",
  opts,
  async () => {
    assert.deepEqual(failed(await smoke(page({ draw: DRAW }))), []);
    const body = `<div style="position:absolute;inset:0;background:linear-gradient(90deg,red,lime,blue)">HUD</div>`;
    const blank = failed(await smoke(page({ body })));
    assert.equal(blank.length, 1);
    assert.match(blank[0], /canvas: the canvas is blank/);
  },
);

// Without the contract each of the three passes waits its full two minutes for it.
test("BROWSER: the smoke refuses a frozen game, a missing file and a missing test contract", {
  ...opts,
  timeout: 600_000,
}, async () => {
  const frozen = page({ draw: DRAW, script: API.replace("frame++;", "") });
  assert.match(failed(await smoke(frozen)).join(), /did not advance/);
  // An absolute address works at a site's root and breaks in a subfolder.
  const absolute = page({ draw: DRAW, body: '<img src="/a/logo.png">' });
  assert.match(failed(await smoke(absolute)).join(), /404/);
  assert.match(failed(await smoke(page({ draw: DRAW, script: "" }))).join(), /__GAME_TEST__/);
});
