// Render a real Sprite Studio page in headless Chrome, drive it, and save a screenshot. It starts
// the REAL Companion server in-process (the real mount, the real token gate) on an ephemeral port
// with a token minted for this run and never written to disk. The PNG goes to the store's captures/.
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createCompanionServer } from "./companion-serve.mjs";
import { loadJenConfig } from "./jen-config.mjs";
import { judgePngFile } from "./pixel-verdict.mjs";
import { launchPage, screenshot, setFileInput, waitForSelector } from "./sprite-studio-cdp.mjs";
import { paths, storeRoot } from "./sprite-studio-paths.mjs";
import { initStore } from "./sprite-studio-store-core.mjs";
import { discoverBrowser } from "./store-image-baker.mjs";
import { unverifiable, verdict } from "./verdict.mjs";

export const BROWSER_HINT =
  "no headless Chrome, Chromium or Edge was found. Install Google Chrome or Microsoft Edge, or set HARNESS_CHROME_BIN to a browser binary in the root config file.";

export const pageUrl = (port, path) => `http://127.0.0.1:${port}${path}`;

/** Signs the page in without a key in its address or in the browser's profile, which are on disk.
 *  A frame inside the page runs this too, so it gets nothing. No page key: a capture owns nothing. */
const signIn = (page, token) =>
  page.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `if (window === top) window.SS_PAGE = Object.freeze(${JSON.stringify({ linkToken: token })});`,
  });

export async function startStudio(repoRoot, { storeDeps, ssDeps } = {}) {
  const root = storeRoot(repoRoot);
  // The capture runner serves an ARBITRARY repoRoot (a scratch project), so the
  // store's `git check-ignore` must run in THAT repo, not the process cwd — assertStoreIgnored takes
  // it as `cwd`. A caller-supplied storeDeps (a test's stubbed exec) still wins.
  initStore(root, { ...storeDeps, cwd: storeDeps?.cwd ?? repoRoot });
  const ss = {
    root,
    repoRoot,
    port: 0,
    token: randomBytes(32).toString("hex"),
    cfg: loadJenConfig(repoRoot, process.env),
    runStartedAt: new Date().toISOString(),
  };
  // A scenario that must exercise a money surface without a live provider injects `ssDeps` (a stub
  // provider + transport). It reaches the generate route as ctx.deps; production leaves it undefined.
  if (ssDeps) ss.deps = ssDeps;
  const server = createCompanionServer({ root: repoRoot, spriteStudio: ss });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  ss.port = server.address().port;
  return { ss, server, url: (path) => pageUrl(ss.port, path) };
}

const call = (fn, arg) => `(${fn.toString()})(${JSON.stringify(arg ?? null)})`;

async function drive(page, { url, token, wait, setup, steps, expect, arg }) {
  await signIn(page, token);
  await page.send("Page.navigate", { url });
  if (wait && !(await waitForSelector(page, wait))) return `the page never showed ${wait}`;
  if (setup) await page.evaluate(call(setup));
  for (const step of steps) {
    if (step.setFiles) await setFileInput(page, step.setFiles.selector, step.setFiles.files);
    else await page.evaluate(call(step, arg));
  }
  await sleep(300);
  if (expect && !(await page.evaluate(call(expect, arg))))
    return `expectation failed: ${expect.name || "expect"}`;
  return null;
}

/**
 * One full-page screenshot of an already-running studio page (studio_screenshot's fallback): one
 * Chrome, its profile under `profileRoot` (removed on close), navigated over CDP. `token` signs the
 * page in and is only ever in memory. → { ok, png } | { ok: false,
 * reason }. `deps` = { discoverBrowser, spawnFn, connectFn } (test seams for a fake Chrome).
 */
export async function captureUrl({
  url,
  token,
  profileRoot,
  wait = "body",
  width = 1440,
  height = 900,
  deps = {},
}) {
  const browser = (deps.discoverBrowser ?? discoverBrowser)();
  if (!browser) return { ok: false, reason: BROWSER_HINT };
  const launched = await launchPage({
    browser,
    width,
    height,
    profileRoot,
    ...(deps.spawnFn ? { spawnFn: deps.spawnFn } : {}),
    ...(deps.connectFn ? { connectFn: deps.connectFn } : {}),
  });
  if (!launched.ok) return { ok: false, reason: launched.reason };
  const { page } = launched;
  try {
    if (token) await signIn(page, token);
    await page.send("Page.navigate", { url });
    if (wait && !(await waitForSelector(page, wait)))
      return { ok: false, reason: `the page never showed ${wait}` };
    await sleep(300);
    return { ok: true, png: await screenshot(page) };
  } catch (e) {
    return { ok: false, reason: `the capture failed: ${e.message}` };
  } finally {
    page.close();
  }
}

export async function capture({
  repoRoot,
  path,
  label,
  wait,
  setup,
  steps = [],
  expect,
  arg,
  width = 1440,
  height = 900,
  ssDeps,
  deps = {},
}) {
  const browser = (deps.discoverBrowser ?? discoverBrowser)();
  if (!browser) return { verdict: unverifiable(BROWSER_HINT) };
  const { ss, server, url } = await startStudio(repoRoot, { storeDeps: deps.storeDeps, ssDeps });
  const launched = await launchPage({ browser, width, height });
  if (!launched.ok) {
    server.close();
    return { verdict: unverifiable(launched.reason) };
  }
  const { page } = launched;
  try {
    const failure = await drive(page, {
      url: url(path),
      token: ss.token,
      wait,
      setup,
      steps,
      expect,
      arg,
    });
    const pngPath = paths(ss.root).captureFile(label);
    mkdirSync(dirname(pngPath), { recursive: true });
    writeFileSync(pngPath, await screenshot(page));
    if (failure) return { verdict: verdict({ status: "fail", reason: failure }), pngPath };
    const pixels = judgePngFile(pngPath);
    if (!pixels.ok)
      return {
        verdict: verdict({ status: "fail", reason: pixels.reason ?? "blank screenshot" }),
        pngPath,
      };
    return {
      verdict: verdict({
        status: "pass",
        checked: 1,
        of: 1,
        unit: "screenshot(s)",
        detail: pngPath,
      }),
      pngPath,
    };
  } finally {
    page.close();
    server.closeAllConnections?.();
    server.close();
  }
}
