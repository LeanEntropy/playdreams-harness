// `studio-extension.mjs check --live`: draw the effect for real and see that its settings do something.
//   changedValues(fields) -> one other allowed value for each field that has one
//   liveWeb({ root, card, source, game, deps }) -> { status, reason?, notes }
//   liveUnity({ root, card, character, deps }) -> { status, reason?, notes }
// web: the studio's own closed frame (client/stage-frame.js) on the bundled fox, in a browser that the
// game's Playwright starts. unity: two pictures from the open editor. status is pass, fail, or
// unverifiable when there is no browser, no three.js or no editor. That is never a pass.
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { exportConfig } from "../characters-export-roots.mjs";
import { extensionHost } from "../characters-extensions-host.mjs";
import {
  cacheDir,
  requestViewer,
  serveCheck,
  viewerJob,
  viewerStatus,
} from "../viewer-runtime.mjs";
import { loadPlaywright } from "../web-run-util.mjs";
import { projectIdentity } from "./art-project.mjs";

const PLUGIN = fileURLToPath(new URL("../../studio-plugins/characters/", import.meta.url));
const FOX = join(PLUGIN, "fixtures/fox/revs/r0-legacy/model.glb");
const LIMIT = 90_000;
const none = (reason) => ({ status: "unverifiable", reason, notes: [] });
const fail = (reason, notes = []) => ({ status: "fail", reason, notes });

const other = {
  range: (f) => (f.max - f.default >= f.default - f.min ? f.max : f.min),
  toggle: (f) => !f.default,
  colour: (f) => (f.default === "#ff2080" ? "#20ff80" : "#ff2080"),
  choice: (f) => f.options.find((o) => o !== f.default),
};
export const defaults = (fields) => Object.fromEntries(fields.map((f) => [f.key, f.default]));
export const changedValues = (fields) =>
  Object.fromEntries(
    fields.map((f) => [f.key, other[f.type](f)]).filter(([, value]) => value !== undefined),
  );

/** The studio's three.js for this project, downloaded once as the studio does. Null, or why not. */
async function viewerProblem(home) {
  if (viewerStatus(home).state !== "ready") {
    requestViewer(home);
    await viewerJob(home);
  }
  const { state, reason } = viewerStatus(home);
  return state === "ready" ? null : `the studio's three.js is not here (${reason ?? state})`;
}

/** Ends something, whatever its state, and waits at most 3 s for it. */
const stop = (end) =>
  Promise.race([
    Promise.resolve()
      .then(end)
      .catch(() => {}),
    delay(3000, null, { ref: false }),
  ]);

/** The game's own browser, or an installed Chrome or Edge. → { browser, kill } */
export async function openBrowser(game, load = loadPlaywright) {
  const { chromium } = load(game);
  let last;
  for (const channel of [undefined, "chrome", "msedge"]) {
    let server;
    try {
      server = await chromium.launchServer({ headless: true, channel });
      return { browser: await chromium.connect(server.wsEndpoint()), kill: () => server.kill() };
    } catch (e) {
      last ??= e;
      await stop(() => server?.kill());
    }
  }
  throw last;
}

const PAGE = `<!doctype html><html data-frames="none"><meta charset="utf-8">
<style>iframe{width:100%;height:100%;border:0;display:block}</style>
<div id="stage" style="width:640px;height:420px"></div>`;

async function serve(home) {
  const files = {
    "/": () => [PAGE, "text/html"],
    "/fox.glb": () => [readFileSync(FOX), "application/octet-stream"],
  };
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, "http://x").pathname;
    let body = files[path]?.();
    const own = /^\/client\/([a-z-]+\.js)$/.exec(path)?.[1];
    const three = /^\/three\/((?:build|examples\/jsm)\/[\w./-]+\.js)$/.exec(path)?.[1];
    try {
      if (own) body = [readFileSync(join(PLUGIN, "client", own)), "text/javascript"];
      if (three && (await serveCheck(home, three)))
        body = [readFileSync(join(cacheDir(home), three)), "text/javascript"];
    } catch {
      /* 404 below */
    }
    res.writeHead(body ? 200 : 404, {
      "content-type": body?.[1] ?? "text/plain",
      "content-security-policy": "frame-src 'none'",
    });
    res.end(body?.[0]);
  });
  await new Promise((done, failed) => {
    server.once("error", failed);
    server.listen(0, "127.0.0.1", done);
  });
  return { server, url: `http://127.0.0.1:${server.address().port}/` };
}

/* c8 ignore start: runs in the page */
async function startStage({ effect, values }) {
  const { createStage } = await import("/client/stage-frame.js");
  const glb = await (await fetch("/fox.glb")).arrayBuffer();
  window.heard = { drawn: 0, rows: [], error: null };
  window.stage = createStage({
    host: document.getElementById("stage"),
    effect,
    glb,
    values,
    pose: { clip: 0, seconds: 0.4 },
    load: async (path) => {
      const answer = await fetch(`/three/${path}`);
      if (!answer.ok) throw Error(`HTTP ${answer.status}`);
      return answer.text();
    },
    on: {
      ready() {},
      view() {},
      drawn: () => window.heard.drawn++,
      check: (m) => (window.heard.rows = m.rows),
      fail: (m) => (window.heard.error = m.error),
    },
  });
}
/* c8 ignore stop */

/** Draws the defaults, every field changed, the defaults again, then each field alone. */
export async function judgeStage({ card, draw, rows }) {
  const base = await draw(defaults(card.fields));
  const changed = changedValues(card.fields);
  if (!Object.keys(changed).length) return fail("no field has a second value to try");
  if (base.equals(await draw({ ...defaults(card.fields), ...changed })))
    return fail("the picture is the same with every setting changed, so the effect does nothing");
  if (!base.equals(await draw(defaults(card.fields))))
    return fail("back at the default values, the character does not look as it did at the start");
  const notes = (await rows()).filter((r) => !r.ok).map((r) => `its own check says: ${r.text}`);
  if (card.fields.length > 1)
    for (const f of card.fields)
      if (Object.hasOwn(changed, f.key)) {
        const alone = await draw({ ...defaults(card.fields), [f.key]: changed[f.key] });
        if (base.equals(alone)) notes.push(`"${f.label}" alone changes nothing you can see`);
      }
  return { status: "pass", notes };
}

export async function liveWeb({ root, card, source, game, deps = {} }) {
  const home = deps.home ?? projectIdentity(root).home;
  const missing = await (deps.viewerProblem ?? viewerProblem)(home).catch((e) => e.message);
  if (missing) return none(missing);
  let opened;
  try {
    opened = await (deps.openBrowser ?? openBrowser)(game);
  } catch (e) {
    return none(`no browser: ${String(e?.message ?? e).split("\n")[0]}`);
  }
  const { browser, kill } = opened;
  const close = async () => {
    await stop(() => browser.close());
    await stop(kill);
  };
  let web;
  try {
    web = await (deps.serve ?? serve)(home);
  } catch (e) {
    await close();
    return none(`the page could not be served: ${e.message}`);
  }
  const { server, url } = web;
  const work = (async () => {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await page.goto(url);
    const heard = () => page.evaluate(() => window.heard);
    let shown = 0;
    // Waits for the picture after a change, and until no further one follows it.
    const settle = async () => {
      let last = shown;
      for (let again = true; again; ) {
        await delay(150);
        const { drawn, error } = await heard();
        if (error) throw Object.assign(Error(error), { effect: true });
        again = drawn === shown || drawn !== last;
        last = drawn;
      }
      shown = last;
    };
    await page.evaluate(startStage, { effect: source, values: defaults(card.fields) });
    await settle();
    const draw = async (values) => {
      await page.evaluate((v) => window.stage.set(v), values);
      await settle();
      return page.locator("#stage iframe").screenshot();
    };
    return judgeStage({ card, draw, rows: async () => (await heard()).rows });
  })();
  work.catch(() => {});
  const late = new AbortController();
  try {
    return await Promise.race([
      work,
      delay(deps.limit ?? LIMIT, null, { signal: late.signal }).then(() =>
        none("the drawing did not finish in time. Look for an endless loop in the effect"),
      ),
    ]);
  } catch (e) {
    return e.effect
      ? fail(`the effect failed: ${e.message}`)
      : none(`the browser stopped: ${String(e?.message ?? e).split("\n")[0]}`);
  } finally {
    late.abort();
    server.close();
    server.closeAllConnections();
    await close();
  }
}

// What the effect, its prefab or the request did wrong. Anything else means that no picture was
// possible now: a closed or busy editor, an old package, nothing published.
const FAULTS = new Set([
  "EXTENSION_REFUSED",
  "BAD_VALUES",
  "NO_PREVIEW",
  "NO_PREFAB",
  "NO_COMPONENT",
  "NO_CLIP",
  "APPLY",
  "CHANGED",
  "SHADER",
  "BLANK",
]);

function characters(root, wanted) {
  if (wanted) return [wanted];
  try {
    return readdirSync(join(root, "art/characters"), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
}

export async function liveUnity({ root, card, character, deps = {} }) {
  const { drawPreview } = deps.drawPreview
    ? deps
    : await import("../../studio-plugins/characters/server/extension-preview.mjs");
  const ctx = {
    paths: {
      projectRoot: root,
      characters: join(root, "art/characters"),
      exportRoots: exportConfig(root).exportRoots,
    },
    config: { engine: "unity" },
    extensions: deps.extensions ?? extensionHost(root, "unity"),
  };
  let answer = { code: "NOT_PUBLISHED", error: "there is no published character to draw" };
  for (const id of characters(root, character)) {
    const ask = (values) => drawPreview(ctx, { id, extension: card.id, values });
    answer = await ask(defaults(card.fields));
    if (answer.code === "NOT_PUBLISHED") continue;
    if (!answer.ok) break;
    const first = answer.png;
    const changed = await ask({ ...defaults(card.fields), ...changedValues(card.fields) });
    answer = changed;
    if (!changed.ok) break;
    if (first.equals(changed.png))
      return fail(`${id}: the picture is the same with every setting changed`);
    // Also catches an effect that ignores its values and moves by itself (_Time, particles).
    answer = await ask(defaults(card.fields));
    if (!answer.ok) break;
    if (!first.equals(answer.png))
      return fail(
        `${id}: back at the default values, the picture is not the first one. Take the time from Apply(), not from Unity's clock, and undo every change`,
      );
    const notes = [changed.model?.warning, changed.note].filter(Boolean);
    return { status: "pass", notes: [`drawn on ${id}`, ...notes] };
  }
  const reason = [answer.error, answer.detail].filter(Boolean).join(" ");
  return FAULTS.has(answer.code) ? fail(reason) : none(reason);
}
