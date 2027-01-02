// Shared helpers for the web-lane runners (run-web-smoke.mjs, run-web-capture.mjs):
// loading Playwright FROM THE PROTOTYPE (the harness itself stays zero-dependency),
// building/booting a `dist` preview server, and driving a page through the
// window.__GAME_TEST__ contract (normative doc: engines/web/agent-extensions/
// _web-template-contract.md). Both runners "boot the game" the same way, so that
// logic lives here once instead of twice.

import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { spawnSyncCmd } from "./lib/env-child.mjs";
import { clientGuard } from "./lib/env-client-guard.mjs";
import { timeLimits } from "./lib/time-limits.mjs";
import { scanBuiltOutput } from "./lib/web-build-output.mjs";
import { guardedBuild } from "./lib/web-secrets.mjs";
import {
  forcedPortArgs,
  killTree,
  pickFreePort,
  probeCommonPorts,
  slugForDir,
  spawnNpmScriptDetached,
  waitForLogUrl,
  waitHealthy,
} from "./web-dev-server.mjs";

// The design's mandated mobile smoke pass (touch, 3x DPR).
export const MOBILE_VIEWPORT = {
  width: 390,
  height: 844,
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
};

// Tiny `--flag value` / `--boolFlag` parser shared by both runner CLIs.
export function parseFlags(argv, boolFlags = []) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const name = a.slice(2);
    if (boolFlags.includes(name)) {
      out[name] = true;
      continue;
    }
    out[name] = argv[++i];
  }
  return out;
}

// Resolve Playwright (or @playwright/test) from the PROTOTYPE's own node_modules —
// never the harness's. Errors clearly if neither is installed there.
export function loadPlaywright(dir) {
  const pkgPath = path.join(path.resolve(dir), "package.json");
  if (!existsSync(pkgPath))
    throw new Error(`no package.json at ${dir} — expected a web-lane prototype (Vite app)`);
  const req = createRequire(pkgPath);
  const tried = [];
  for (const name of ["playwright", "@playwright/test"]) {
    try {
      return req(name);
    } catch (e) {
      tried.push(`${name}: ${e.message}`);
    }
  }
  throw new Error(
    `Playwright not found in ${dir}'s node_modules (tried playwright, @playwright/test). ` +
      `Add one as a devDependency and \`npm install\` in the prototype (the harness stays zero-dependency; ` +
      `Playwright must live in the prototype). ${tried.join("; ")}`,
  );
}

export function runNpmScriptSync(dir, args, scrub = []) {
  const r = spawnSyncCmd("npm", args, { cwd: dir, encoding: "utf8", scrub });
  return { ok: r.status === 0, exitCode: r.status, output: (r.stdout || "") + (r.stderr || "") };
}

const sayWarning = (text) => console.error(`[web-build] WARNING: ${text}`);

// `npm run build`, between the check of what Vite would put into the page and the scan of the folder it
// wrote. Only a password or key inside stops it (caller surfaces `output`, which names keys and files,
// never values), until the user allows it. Anything else the checks notice is a warning.
export function buildDist(
  dir,
  { guard = clientGuard, scan, run = runNpmScriptSync, root, warn = sayWarning } = {},
) {
  let line = "";
  const r = guardedBuild(dir, {
    root,
    guard,
    warn,
    run(result) {
      const since = Date.now();
      const built = run(dir, ["run", "build"], result.scrub);
      if (!built.ok) return built;
      const s = scanBuiltOutput(dir, { result, since, ...(scan ? { scan } : {}) });
      line = `\n[env] ${s.line}`;
      if (!s.ok) warn(s.line);
      return { ...built, stray: s.stray };
    },
  });
  return r.ok ? { ...r, output: `${r.output}${line}` } : r;
}

// Boot `npm run preview` against the just-built dist/, detect its port, health-check
// it, and hand back a `stop()` to kill it when the caller is done. Ephemeral — NOT
// registered in web-dev-server's dev-servers.json (that registry is for `dev` mode
// reuse only; a dist-mode preview is one-shot per smoke/capture run).
export async function bootPreview(dir, opts = {}) {
  const guard = clientGuard(dir, { command: "serve", mode: "production" }); // vite preview
  if (!guard.ok) return { ok: false, error: guard.error };
  const label = `${slugForDir(dir)}-preview-${process.pid}`;
  const port = await pickFreePort();
  const forcedUrl = `http://127.0.0.1:${port}/`;
  const { pid, logPath } = spawnNpmScriptDetached(
    dir,
    "preview",
    label,
    forcedPortArgs(port),
    null,
    guard.result?.scrub,
  );

  let url = (await waitHealthy(forcedUrl, opts)) ? forcedUrl : null;
  if (!url) {
    // Rare: the preview script didn't honor --port/--host/--strictPort — fall
    // back to log-scraping / probing Vite preview's default range (4173+).
    url =
      (await waitForLogUrl(logPath, opts)) ?? (await probeCommonPorts({ basePort: 4173, ...opts }));
  }
  if (!url) {
    killTree(pid, port);
    return {
      ok: false,
      error: `preview server did not become reachable within timeout (see ${logPath})`,
    };
  }
  return { ok: true, url, pid, logPath, stop: () => killTree(pid, Number(new URL(url).port)) };
}

// Each Playwright version asks for one exact browser build. → the newest headless build that is on this
// computer beside it, or null.
export function installedHeadless(wanted) {
  const store = /^(.*?[\\/])chromium[\w]*-\d+[\\/]/.exec(wanted)?.[1];
  const list = (dir) => (existsSync(dir) ? readdirSync(dir) : []);
  const builds = list(store ?? "").filter((d) => /^chromium_headless_shell-\d+$/.test(d));
  builds.sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  for (const build of builds.map((d) => path.join(store, d)))
    for (const sub of list(build).filter((d) => d.startsWith("chrome-")))
      for (const file of list(path.join(build, sub)))
        if (/^(?:chrome-headless-shell|headless_shell)(?:\.exe)?$/.test(file))
          return path.join(build, sub, file);
  return null;
}

export async function launchChromium({ chromium }) {
  try {
    return await chromium.launch({ headless: true });
  } catch (e) {
    if (!/Executable doesn't exist/.test(e.message)) throw e;
    const executablePath = installedHeadless(chromium.executablePath());
    if (executablePath) return chromium.launch({ headless: true, executablePath });
    throw new Error(
      "Playwright has no browser on this computer. After the user's yes, run in the game's folder, with the network: npx playwright install chromium-headless-shell",
    );
  }
}

// Launch headless chromium, navigate to `<url>?testMode=1`, and wrap the page with
// the __GAME_TEST__ contract calls. Collects console errors + pageerrors as they
// happen (not just at the end) so a transient error during boot is never missed.
export async function launchGameTestPage({
  playwright,
  url,
  viewport = null,
  timeoutMs = timeLimits().startMs,
  hookMs = 120_000,
}) {
  const browser = await launchChromium(playwright);
  let context;
  // Anything that throws after the browser exists (newContext, newPage, goto — the
  // primary path a FAILING run takes) must close it before rethrowing, or every
  // failed smoke/capture leaks an orphaned headless chromium.
  try {
    const contextOpts = viewport
      ? {
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: viewport.deviceScaleFactor ?? 1,
          isMobile: !!viewport.isMobile,
          hasTouch: !!viewport.hasTouch,
        }
      : {};
    context = await browser.newContext(contextOpts);
    const page = await context.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(String(err?.message || err)));

    const target = url.includes("?") ? `${url}&testMode=1` : `${url}?testMode=1`;
    await page.goto(target, { waitUntil: "load", timeout: timeoutMs });

    let hasGameTest = true;
    try {
      await page.waitForFunction(() => !!window.__GAME_TEST__, null, { timeout: hookMs });
    } catch {
      hasGameTest = false;
    }

    return buildHandle({ page, context, browser, consoleErrors, pageErrors, hasGameTest });
  } catch (e) {
    if (context) {
      try {
        await context.close();
      } catch {
        /* already gone */
      }
    }
    try {
      await browser.close();
    } catch {
      /* already gone */
    }
    throw e;
  }
}

function buildHandle({ page, context, browser, consoleErrors, pageErrors, hasGameTest }) {
  return {
    page,
    context,
    browser,
    consoleErrors,
    pageErrors,
    hasGameTest,
    async renderGameToText() {
      const raw = await page.evaluate(() => window.__GAME_TEST__.renderGameToText());
      try {
        return JSON.parse(raw);
      } catch {
        return { raw };
      }
    },
    async advanceTime(ms) {
      return page.evaluate((m) => window.__GAME_TEST__.advanceTime(m), ms);
    },
    async injectInput(action, opts) {
      return page.evaluate(({ a, o }) => window.__GAME_TEST__.injectInput(a, o), {
        a: action,
        o: opts,
      });
    },
    async setSeed(seed) {
      return page.evaluate((s) => window.__GAME_TEST__.setSeed(s), seed);
    },
    async getErrors() {
      return page.evaluate(() => (window.__GAME_TEST__ ? window.__GAME_TEST__.getErrors() : []));
    },
    // Real touchscreen tap (needs a hasTouch context, e.g. MOBILE_VIEWPORT) —
    // drives the browser's touch pipeline, not the semantic injectInput path,
    // so touch double-fire bugs (touch + emulated mouse) are reachable.
    async tap(x, y) {
      return page.touchscreen.tap(x, y);
    },
    // Burst capture for the motion/feel channel (B1): interleave screenshots
    // with advanceTime steps. Returns PNG Buffers — feed them (written to
    // disk) to motion-verdict.mjs for the static/motion/flicker verdict +
    // contact sheet.
    async captureBurst({ frames = 6, stepMs = 100 } = {}) {
      const out = [];
      for (let i = 0; i < frames; i++) {
        if (i > 0) await page.evaluate((m) => window.__GAME_TEST__.advanceTime(m), stepMs);
        out.push(await page.screenshot({ type: "png" }));
      }
      return out;
    },
    async close() {
      try {
        await context.close();
      } catch {
        /* already gone */
      }
      try {
        await browser.close();
      } catch {
        /* already gone */
      }
    },
  };
}
