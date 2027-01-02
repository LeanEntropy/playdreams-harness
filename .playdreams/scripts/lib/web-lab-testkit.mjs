// Test support for the web lanes: a throwaway workspace holding a REAL copy of a shipped template,
// with Vite, TypeScript, Phaser, three and Playwright borrowed from an existing install. The harness
// ships none of them, so a test that needs them skips VISIBLY when no install is found.
//
//   PD_TEST_WEB_MODULES=<a node_modules folder with vite, typescript, phaser, three, @playwright/test>
//
// Without the variable, the web-prototypes workspace beside this checkout is used when it exists, or
// the one beside the main checkout: the push run tests in a worktree. Naming a folder that lacks a
// package is a FAILURE, because a skip would read as "proved". The borrowed
// folder is never written to: each package is linked on its own, so Vite's scratch folder
// (node_modules/.vite-temp) lands in the throwaway copy.
import { cpSync, existsSync, mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { HARNESS_ROOT } from "../paths.mjs";
import { loadPlaywright } from "../web-run-util.mjs";
import { mainCheckoutRootFs } from "./env-worktree.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const NEEDED = ["vite", "typescript", "phaser", "three", "@playwright/test"];
const TEMPLATES = { phaser: "phaser-vite", three: "threejs-vite" };

export const templateDir = (framework) =>
  join(HARNESS_ROOT, ".playdreams/engines/web/templates", TEMPLATES[framework]);

const missingIn = (dir) => NEEDED.filter((n) => !existsSync(join(dir, n, "package.json")));

export function findWebModules({ env = process.env, root = HARNESS_ROOT } = {}) {
  const named = env.PD_TEST_WEB_MODULES?.trim();
  if (named) {
    const missing = missingIn(named);
    if (!missing.length) return named;
    throw new Error(
      `PD_TEST_WEB_MODULES is set to ${named}, but it lacks ${missing.join(", ")}. Fix the path, or unset it to skip the web tests.`,
    );
  }
  return [root, mainCheckoutRootFs(root)]
    .filter(Boolean)
    .map((dir) => resolve(dir, "..", "playdreams-web-prototypes", "node_modules"))
    .find((dir) => !missingIn(dir).length);
}

export const NO_WEB_MODULES =
  "no Vite/Phaser/three/Playwright install found (set PD_TEST_WEB_MODULES to a node_modules folder)";

/**
 * The `skip` value of a test that needs a browser: false when one starts, else what is missing. Any
 * other launch error is left for the test itself to fail on.
 */
export async function browserSkip(modules = findWebModules()) {
  if (!modules) return NO_WEB_MODULES;
  try {
    await (await loadPlaywright(join(modules, "..")).chromium.launch()).close();
  } catch (e) {
    if (/Executable doesn't exist/.test(e.message))
      return "Playwright's browser is not installed (npx playwright install chromium)";
  }
  return false;
}

/** A node_modules folder in `dir` whose entries link to the borrowed install's packages. */
export function linkWebModules(dir, modules = findWebModules()) {
  const dest = join(dir, "node_modules");
  mkdirSync(dest, { recursive: true });
  for (const name of readdirSync(modules)) {
    if (name.startsWith(".") && name !== ".bin") continue;
    symlinkSync(join(modules, name), join(dest, name), "junction");
  }
}

/** A temp workspace with `prototypes/<id>` copied from the shipped template, dependencies linked. */
export function makeWebWorkspace(framework = "phaser", id = "my-game") {
  const root = makeTempDir("web-lab-");
  const proto = join(root, "prototypes", id);
  cpSync(templateDir(framework), proto, {
    recursive: true,
    filter: (p) => !/[\\/](node_modules|dist)$/.test(p),
  });
  linkWebModules(proto);
  return { root, proto, id };
}

/** Start the prototype's own Vite dev server and record what its file watcher sees. */
export async function startWatchedVite(proto) {
  const { pathToFileURL } = await import("node:url");
  const entry = pathToFileURL(join(proto, "node_modules/vite/dist/node/index.js")).href;
  const { createServer } = await import(entry);
  const server = await createServer({
    root: proto,
    configFile: join(proto, "vite.config.ts"),
    logLevel: "silent",
    server: { port: 0, strictPort: false },
    // No page is loaded here. Without this Vite bundles the dependencies in native threads that go on
    // after close(), and a test process that ends meanwhile can crash (0xC0000005 on Windows).
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  await server.listen();
  const events = [];
  server.watcher.on("all", (event, file) => events.push(`${event} ${file.replaceAll("\\", "/")}`));
  return { server, events, url: server.resolvedUrls.local[0], close: () => server.close() };
}

/** Poll until `check()` is truthy, else return its last value. */
export async function until(check, { timeoutMs = 10_000, everyMs = 50 } = {}) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await check();
    if (v || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, everyMs));
  }
}
