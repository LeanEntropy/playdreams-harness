// Headed real-Chrome launch for perf measurement, plus the adapter assert.
// Generalised from a headed persistent-context launcher. Playwright is resolved from the PROJECT
// (the prototype that owns the game), never bundled with the skill.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { makeProjectTempDir } from "../../lib/project-tmp.mjs";

/** Flags that make perf numbers meaningless. Rejected before launch, never silently dropped. */
export const FORBIDDEN_FLAGS = [
  "--disable-gpu",
  "--disable-gpu-vsync",
  "--disable-frame-rate-limit",
  "--use-gl=swiftshader",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
  "--headless",
];

/** Throttling that would distort a background or occluded window. */
export const BASE_FLAGS = [
  "--force-device-scale-factor=1",
  "--disable-renderer-backgrounding",
  "--disable-background-timer-throttling",
  "--disable-backgrounding-occluded-windows",
  "--enable-precise-memory-info",
];

export function forbiddenIn(args) {
  return args.filter((a) => {
    const flag = String(a).split("=")[0];
    return (
      FORBIDDEN_FLAGS.some((f) => a === f || flag === f || (f.includes("=") && a.startsWith(f))) ||
      /swiftshader/i.test(a)
    );
  });
}

/** Software or virtual adapters: never a perf result, whatever the tier says. */
export function isSoftwareRenderer(renderer) {
  return /swiftshader|llvmpipe|softpipe|lavapipe|microsoft basic render|software adapter|mesa offscreen/i.test(
    String(renderer ?? ""),
  );
}

/** window: "fullscreen" | { width, height }. The default (fixed 1920x1080) is a labelled change from fullscreen. */
export function buildLaunchOptions({
  tier,
  window: win = { width: 1920, height: 1080 },
  extraArgs = [],
}) {
  const args = [...BASE_FLAGS];
  if (win === "fullscreen") args.push("--start-fullscreen");
  else args.push(`--window-size=${win.width},${win.height}`, "--window-position=0,0");
  args.push(...(tier.flags ?? []), ...extraArgs);
  const bad = forbiddenIn(args);
  if (bad.length) throw new Error(`forbidden Chrome flag(s) for a perf run: ${bad.join(" ")}`);
  return {
    channel: tier.channel ?? "chrome",
    headless: false,
    viewport: null,
    ignoreDefaultArgs: ["--enable-automation", "--enable-unsafe-swiftshader"],
    args,
    windowMode: win === "fullscreen" ? "fullscreen" : `fixed ${win.width}x${win.height}`,
  };
}

/** Import Playwright's chromium from the project dir (where @playwright/test or playwright is installed). */
export async function loadChromium(projectDir) {
  const req = createRequire(path.join(path.resolve(projectDir), "package.json"));
  for (const id of ["@playwright/test", "playwright", "playwright-core"]) {
    try {
      const mod = await import(pathToFileURL(req.resolve(id)).href);
      const chromium = mod.chromium ?? mod.default?.chromium;
      if (chromium) return { chromium, from: id };
    } catch {}
  }
  throw new Error(
    `Playwright not found from ${projectDir}: npm i -D @playwright/test there (the skill does not bundle it)`,
  );
}

export function makeProfileDir(tag) {
  return makeProjectTempDir(`realgpu-${tag}-`);
}

export function removeDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch {}
}

/** Launch a persistent headed Chrome context in a fresh temp profile. Returns { context, profile, options }. */
export async function launchChrome(chromium, { tier, window, extraArgs, tag = "run" }) {
  const options = buildLaunchOptions({ tier, window, extraArgs });
  const { windowMode, ...pw } = options;
  if (pw.headless !== false) throw new Error("perf runs are headed only");
  const profile = makeProfileDir(tag);
  try {
    const context = await chromium.launchPersistentContext(profile, pw);
    return { context, profile, options };
  } catch (e) {
    removeDir(profile);
    throw e;
  }
}

/**
 * Compile a tier's `expect` (string or RegExp) and check an adapter reading.
 * adapter: { renderer, vendor, source: "game-canvas" | "renderer-expr" | "throwaway" | "none", verified }
 * Returns { ok, verified, reasons[] }. ok=false means the run must not count as a tier result.
 */
export function checkAdapter(adapter, tier) {
  const reasons = [];
  const r = String(adapter?.renderer ?? "");
  const expect = tier.expect instanceof RegExp ? tier.expect : new RegExp(tier.expect ?? ".", "i");
  if (!r) reasons.push("adapter-unreadable: WEBGL_debug_renderer_info returned nothing");
  if (isSoftwareRenderer(r))
    reasons.push(
      `software-renderer: "${r}" is a software rasteriser; perf numbers are meaningless`,
    );
  if (r && !expect.test(r))
    reasons.push(
      `adapter-mismatch: tier "${tier.name ?? "?"}" expects ${expect} but the game ran on "${r}". ` +
        "On a hybrid laptop Chrome's default is the iGPU: check the tier flags (--force_high_performance_gpu) and the OS per-app GPU preference for Chrome. Do not fall back.",
    );
  if (adapter && adapter.verified === false)
    reasons.push(
      `adapter-unverified: renderer read from a ${adapter.source} canvas, not the game's own context; set "rendererExpr" or "canvasSelector" in the config`,
    );
  return { ok: reasons.length === 0, verified: adapter?.verified === true, reasons };
}

export function assertAdapter(adapter, tier) {
  const c = checkAdapter(adapter, tier);
  if (!c.ok) throw new Error(`GPU assert failed: ${c.reasons.join("; ")}`);
  return c;
}
