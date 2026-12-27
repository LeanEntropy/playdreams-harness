// The native shell in a real browser, with a stand-in for the bridge Capacitor puts on the page.
// The behaviour on a phone (does Android really send these events?) needs a phone.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { loadPlaywright } from "../web-run-util.mjs";
import { listSite } from "./js-release-manifest.mjs";
import { serveFolder } from "./js-release-serve.mjs";
import { applyShell, SHELL } from "./mobile-shell.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { browserSkip, findWebModules } from "./web-lab-testkit.mjs";

const PAGE = `<!doctype html>
<html>
  <!-- <head> in a comment -->
  <head>
    <title>Game</title>
    <link rel="manifest" href="./app.webmanifest" />
    <script>window.early = window.AudioContext;</script>
  </head>
  <body><header>score</header></body>
</html>`;

function site(files = {}) {
  const dir = makeTempDir("mobshell-");
  for (const [name, body] of Object.entries({ "index.html": PAGE, ...files })) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  return dir;
}

test("the shell comes before every script of the game, and the web-only parts are gone", () => {
  const dir = site({
    "sw.js": "x",
    ".nojekyll": "",
    "art/.thumbs/a.png": "x",
    "art/hero.png~": "x",
    "art/hero.png": "x",
    _headers: "x",
  });
  const { notes } = applyShell(dir);
  const html = readFileSync(join(dir, "index.html"), "utf8");
  assert.match(
    html,
    /<!-- <head> in a comment -->\s*<head>\s*<script src="\.\/playdreams-shell\.js">/,
  );
  assert.doesNotMatch(html, /manifest/);
  assert.deepEqual(
    listSite(dir).map((f) => f.path),
    ["_headers", "art/hero.png", "index.html", SHELL],
  );
  assert.equal(notes.length, 2);
  assert.match(notes[0], /sw\.js/);
  assert.match(notes[1], /\.nojekyll, art\/\.thumbs\/a\.png, art\/hero\.png~/);
  assert.deepEqual(applyShell(site()).notes, [], "nothing to say about an ordinary game");
});

test("a page without a head gets the shell first, too", () => {
  for (const [page, want] of [
    ["<!doctype html><header></header>", /^<!doctype html><script [^>]*><\/script>\n<header>/],
    ["<!-- a --><html lang=en>\n<p>", /^<!-- a --><html lang=en>\n<script /],
    ["<p>hi", /^<script /],
  ]) {
    const dir = site({ "index.html": page });
    applyShell(dir);
    assert.match(readFileSync(join(dir, "index.html"), "utf8"), want);
    assert.ok(existsSync(join(dir, SHELL)));
  }
});

test("a .gz file, which Android would unpack and rename, is a warning by name", () => {
  const dir = site({ "data/level.json.gz": "x", "game.js": "x", "game.js.gz": "x" });
  const { notes } = applyShell(dir);
  assert.equal(notes.length, 2);
  assert.match(notes[0], /left out of the app: game\.js\.gz/);
  assert.match(notes[1], /data\/level\.json\.gz.*another ending/);
  assert.ok(existsSync(join(dir, "data/level.json.gz")) && !existsSync(join(dir, "game.js.gz")));
});

const modules = findWebModules();
const opts = { skip: await browserSkip(modules), timeout: 120_000 };

// What Capacitor's JSExport puts on the page: a plugin object with addListener and its methods.
function bridge() {
  const listeners = {};
  window.calls = [];
  window.seen = [];
  window.fire = (name) => {
    for (const f of listeners[name] ?? []) f({});
  };
  window.Capacitor = {
    Plugins: {
      App: {
        addListener: (name, f) => {
          listeners[name] ??= [];
          listeners[name].push(f);
        },
        minimizeApp: () => {
          window.calls.push("minimizeApp");
          return Promise.resolve();
        },
      },
    },
  };
  for (const n of ["pause", "resume", "back"])
    window.addEventListener(`playdreams:${n}`, () => window.seen.push(n));
}

async function open(t, { native = true } = {}) {
  const dir = site();
  applyShell(dir);
  const server = await serveFolder({ dir, base: "/" });
  const browser = await loadPlaywright(join(modules, "..")).chromium.launch({
    args: ["--autoplay-policy=no-user-gesture-required"],
  });
  t.after(async () => {
    await browser.close();
    await server.close();
  });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  if (native) await page.addInitScript(bridge);
  await page.goto(server.url);
  // A second of a tone as a file, for <audio> elements.
  await page.evaluate(() => {
    const samples = Array.from({ length: 8000 }, (_, i) => 128 + 90 * Math.sin(i / 3));
    // RIFF header of an 8-bit mono file at 8000 samples a second.
    const header = [
      "RIFF",
      36 + 8000,
      "WAVE",
      "fmt ",
      16,
      0x0001_0001,
      8000,
      8000,
      0x0008_0001,
      "data",
      8000,
    ].map((v) => (typeof v === "string" ? v : new Uint32Array([v])));
    const file = new Blob([...header, new Uint8Array(samples)], { type: "audio/wav" });
    window.tone = URL.createObjectURL(file);
    window.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    // On a busy computer the sound device can take over a second to answer.
    window.reaches = async (context, state) => {
      for (let i = 0; i < 100 && context.state !== state; i++) await window.sleep(50);
    };
  });
  return { page, errors };
}

test(
  "BROWSER: leaving the app silences running sound, and coming back restores only that",
  opts,
  async (t) => {
    const { page, errors } = await open(t);
    const r = await page.evaluate(async () => {
      const running = new AudioContext();
      const own = new AudioContext();
      await running.resume();
      await own.suspend(); // the game's own mute
      const [music, muted] = [new Audio(window.tone), new Audio(window.tone)];
      music.loop = true;
      await music.play();
      await muted.play();
      muted.pause();
      const auto = document.createElement("audio");
      Object.assign(auto, { src: window.tone, autoplay: true, loop: true });
      document.body.append(auto);
      await window.sleep(300);
      const state = () => [running.state, own.state, music.paused, muted.paused, auto.paused];
      const out = { before: state() };
      window.fire("pause");
      window.fire("pause");
      await window.sleep(200);
      await window.reaches(running, "suspended");
      out.away = state();
      window.fire("resume");
      window.fire("resume");
      await window.sleep(200);
      await window.reaches(running, "running");
      out.back = state();
      return { ...out, seen: window.seen, same: running instanceof window.early };
    });
    const playing = ["running", "suspended", false, true, false];
    assert.deepEqual(r.before, playing);
    assert.deepEqual(r.away, ["suspended", "suspended", true, true, true]);
    assert.deepEqual(r.back, playing);
    assert.deepEqual(
      r.seen,
      ["pause", "resume"],
      "each once, however often Android repeats itself",
    );
    assert.equal(r.same, true, "the page's first script already gets the watched one");
    assert.deepEqual(errors, []);
  },
);

test("BROWSER: sound started while the app is away waits for the player", opts, async (t) => {
  const { page, errors } = await open(t);
  const r = await page.evaluate(async () => {
    window.fire("pause");
    const context = new AudioContext();
    const effect = new Audio(window.tone);
    effect.loop = true;
    await effect.play();
    context.resume();
    await window.sleep(400);
    const away = [context.state, effect.paused];
    window.fire("resume");
    await window.sleep(300);
    await window.reaches(context, "running");
    return { away, back: [context.state, effect.paused] };
  });
  assert.deepEqual(r, { away: ["suspended", true], back: ["running", false] });
  assert.deepEqual(errors, []);
});

test("BROWSER: Back is the game's to use; unused, it minimises the app", opts, async (t) => {
  const { page } = await open(t);
  const r = await page.evaluate(() => {
    window.fire("backButton");
    const free = [...window.calls];
    window.addEventListener("playdreams:back", (e) => e.preventDefault());
    window.fire("backButton");
    return { free, all: window.calls, seen: window.seen };
  });
  assert.deepEqual(r, { free: ["minimizeApp"], all: ["minimizeApp"], seen: ["back", "back"] });
});

test("BROWSER: without the native bridge the shell changes nothing", opts, async (t) => {
  const { page, errors } = await open(t, { native: false });
  assert.equal(await page.evaluate(() => /native code/.test(AudioContext.toString())), true);
  assert.deepEqual(errors, []);
});
