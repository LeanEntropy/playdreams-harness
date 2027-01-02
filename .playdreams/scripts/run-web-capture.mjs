// The web capture runner — the web-lane analog of run-capture.mjs (Godot) / unity-capture.
// Boots the prototype (fresh `dist` build + preview by default, or the live `dev` server, or
// an explicit `--url` override), waits for window.__GAME_TEST__ and lets 1s of sim time pass
// (`advanceTime(1000)`) so the scene has content, then screenshots the page and runs it
// through pixel-verdict.mjs's blank/low-variance gate.
//
//   node run-web-capture.mjs --dir <abs> (--shot <id> | --label <label>) [--prototype <id>]
//                            [--mode dev|dist] [--url <override>] [--viewport WxH]
//
// `--shot <id>` resolves a NAMED shot from <dir>/shots.json — the framing (camera, viewport,
// DPR, sim time, frozen input) is declared once and applied by the runner, so two runs are
// comparable. `--label` stays for ad-hoc captures and is explicitly NOT comparison-grade.
//
// PNG saved to .playdreams/var/screenshots/web/<label>-<timestamp>.png (mirrors the Godot
// runner's screenshots/ convention, under a `web/` subdir since one harness install here
// serves many prototypes). A `--shot` capture also writes a <png>.json sidecar with the
// applied framing. Every capture also writes <name>.rects.json — the DOM text elements' rects in
// image px (lib/capture-rects.mjs; canvas-drawn text is not visible to it), recorded as `rects`
// {status: present|absent}. Prints the absolute pngPath as the LAST stdout line. Writes an
// additive `capture` record into feature-verify.json ({pngPath, prototypeId, label}). Exit 0 = a
// real (non-blank) screenshot was saved; 1 = boot/screenshot failure or a blank/uniform frame.
import "./lib/help-gate.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stampCaptureSidecar } from "./capture-provenance.mjs";
import { readFeatureId, stampFreshness, writeVerifyRecord } from "./feature-verify-record.mjs";
import { dumpWebRects } from "./lib/capture-rects.mjs";
import { withPipelineEvent } from "./lib/pipeline-event.mjs";
import { RETENTION_ENV, screenshotRetention } from "./lib/screenshot-retention.mjs";
import { pruneCaptures, readAdapter } from "./lib/web-adapter.mjs";
import { domTextProbe } from "./lib/web-text-probe.mjs";
import { VAR_DIR } from "./paths.mjs";
import { judgePngFile } from "./pixel-verdict.mjs";
import { startServer as startDevServer } from "./web-dev-server.mjs";
import {
  bootPreview,
  buildDist,
  launchGameTestPage,
  loadPlaywright,
  parseFlags,
} from "./web-run-util.mjs";
import { loadShots, SHOT_DEFAULT_SIM_MS, shotSidecar, viewportForShot } from "./web-shots.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const HARNESS_ROOT = path.resolve(here, "..", "..");
const SCREENSHOTS_WEB_DIR = path.join(HARNESS_ROOT, VAR_DIR, "screenshots", "web");

function usage() {
  console.error(
    "usage: node run-web-capture.mjs --dir <abs> (--shot <id> | --label <label>) [--prototype <id>] [--mode dev|dist] [--url <override>] [--viewport WxH]",
  );
}

// Pure: "WxH" -> {width,height}; null if malformed (caller falls back to the default viewport).
export function parseViewport(s) {
  const m = /^(\d+)x(\d+)$/i.exec(String(s ?? "").trim());
  return m ? { width: Number(m[1]), height: Number(m[2]) } : null;
}

// A shot that poses the camera (or names an `apply` hook) needs the template's
// OPTIONAL __GAME_TEST__.applyShot. Without it the framing cannot be honoured, so
// the run FAILS rather than silently capturing the default camera.
async function applyShotToPage(gp, shot) {
  const has = await gp.page.evaluate(() => typeof window.__GAME_TEST__.applyShot === "function");
  if (!has && (shot.camera || shot.apply))
    throw new Error(
      `shot "${shot.id}" declares ${shot.camera ? "a camera" : "an apply hook"} but the template exposes no __GAME_TEST__.applyShot — only camera-independent shots are available here`,
    );
  if (has) await gp.page.evaluate((s) => window.__GAME_TEST__.applyShot(s), shot);
  return has;
}

async function resolveUrl({ dir, mode, urlOverride }) {
  if (urlOverride) return { url: urlOverride, cleanup: async () => {} };
  if (mode === "dev") {
    const r = await startDevServer(dir, { noHmr: true });
    if (!r.ok) throw new Error(`dev server: ${r.error}`);
    if (r.reused && !r.noHmr)
      console.error(
        "[web-capture] WARNING: reusing a dev server started with HMR ON — a concurrent file save can destroy the page mid-capture (stop it and re-run for a harness-owned, HMR-off server)",
      );
    return { url: r.url, cleanup: async () => {} };
  }
  const build = buildDist(dir);
  if (!build.ok) throw new Error(`npm run build failed (exit ${build.exitCode}):\n${build.output}`);
  const preview = await bootPreview(dir);
  if (!preview.ok) throw new Error(`npm run preview: ${preview.error}`);
  return { url: preview.url, cleanup: async () => preview.stop() };
}

function timestampSlug(now = new Date()) {
  return now.toISOString().replace(/[:.]/g, "-");
}

// Blank-frame gate: decode via the bundled zero-dep decoder (png-codec.mjs) so the
// gate ALWAYS runs, and FAIL CLOSED on an undecodable file (the old optional-pngjs
// path silently passed when the module wasn't installed — a runtime gate must not
// fail open). judgePngFile lives in pixel-verdict.mjs, shared with run-capture.mjs.

async function main() {
  const args = parseFlags(process.argv.slice(2), []);
  if (!args.dir || !(args.label || args.shot)) {
    usage();
    process.exit(1);
    return;
  }
  const mode = args.mode === "dev" ? "dev" : "dist";

  // Resolve the named shot BEFORE booting anything — a malformed registry should
  // cost nothing and say exactly what is wrong.
  let shot = null;
  if (args.shot) {
    const reg = loadShots(args.dir);
    if (!reg.ok) {
      console.log(JSON.stringify({ status: "shots_invalid", errors: reg.errors }));
      for (const e of reg.errors) console.error(`[web-capture] shots.json: ${e}`);
      process.exit(1);
      return;
    }
    shot = reg.shots.find((s) => s.id === args.shot) ?? null;
    if (!shot) {
      const known = reg.shots.map((s) => s.id).join(", ") || "(none)";
      console.error(`[web-capture] no shot "${args.shot}" in ${reg.path} — known: ${known}`);
      process.exit(1);
      return;
    }
  }
  const label = args.label ?? shot.id;

  let playwright;
  try {
    playwright = loadPlaywright(args.dir);
  } catch (e) {
    console.log(JSON.stringify({ status: "playwright_missing", error: String(e.message || e) }));
    process.exit(1);
    return;
  }

  let resolved;
  try {
    resolved = await resolveUrl({ dir: args.dir, mode, urlOverride: args.url });
  } catch (e) {
    console.log(JSON.stringify({ status: "boot_failed", error: String(e.message || e) }));
    process.exit(1);
    return;
  }

  // A shot OWNS its viewport and DPR — inheriting the runner's default is exactly
  // the drift the registry exists to remove, so --viewport does not override it.
  const viewport = shot
    ? viewportForShot(shot)
    : args.viewport
      ? parseViewport(args.viewport)
      : null;
  let pngPath;
  let sidecar = null;
  let rects = { status: "absent", why: "not reached" };
  let adapter = null;
  try {
    const gp = await launchGameTestPage({ playwright, url: resolved.url, viewport });
    try {
      if (!gp.hasGameTest) throw new Error("window.__GAME_TEST__ never appeared");
      const applied = shot ? await applyShotToPage(gp, shot) : false;
      // let the scene draw real content before the shot
      await gp.advanceTime(shot ? (shot.simTimeMs ?? SHOT_DEFAULT_SIM_MS) : 1000);
      pngPath = path.join(SCREENSHOTS_WEB_DIR, `${label}-${timestampSlug()}.png`);
      mkdirSync(path.dirname(pngPath), { recursive: true });
      await gp.page.screenshot({ path: pngPath });
      pngPath = path.resolve(pngPath);
      // Same page state as the PNG: DOM text rects -> <name>.rects.json (diagnostic, never fatal).
      rects = await dumpWebRects(gp.page, pngPath, label, domTextProbe);
      adapter = await readAdapter(gp.page);
      if (shot) {
        sidecar = { ...shotSidecar(shot, viewport, applied), adapter: adapter.renderer ?? null };
        writeFileSync(`${pngPath}.json`, `${JSON.stringify(sidecar, null, 2)}\n`);
      }
    } finally {
      await gp.close();
    }
  } catch (e) {
    console.log(JSON.stringify({ status: "error", error: String(e.message || e) }));
    process.exit(1);
    return;
  } finally {
    try {
      await resolved.cleanup();
    } catch {
      /* best effort */
    }
  }

  // The honest label (merged into the shot sidecar, or a new one): a shot poses state and camera.
  stampCaptureSidecar(pngPath, {
    origin: "engine-capture",
    input: sidecar ? "posed" : "none",
    ...(sidecar ? { inputFile: "shots.json" } : {}),
    label,
    root: HARNESS_ROOT,
  });
  const pixel = judgePngFile(pngPath);
  const record = stampFreshness(
    {
      pngPath,
      prototypeId: args.prototype ?? null,
      label,
      pixel,
      adapter,
      ...(sidecar ? { shot: sidecar } : {}),
      rects,
    },
    { featureId: readFeatureId(HARNESS_ROOT), root: HARNESS_ROOT, pngPath },
  );
  // Fail-OPEN here, fail-CLOSED at the gate (an unwritten record reads as unverified).
  const w = writeVerifyRecord("capture", record, { root: HARNESS_ROOT });
  if (!w.ok) console.error(`[web-capture] WARNING: could not record the capture: ${w.error}`);

  if (sidecar)
    console.log(
      `[web-capture] shot "${sidecar.shot}": ${sidecar.viewport.width}x${sidecar.viewport.height}@${sidecar.dpr}x, sim ${sidecar.simTimeMs}ms, camera ${sidecar.camera ? "posed" : "default"} -> ${pngPath}.json`,
    );
  else console.log("[web-capture] ad-hoc --label capture: NOT comparison-grade (use --shot)");
  console.log(
    rects.status === "present"
      ? `[web-capture] element rects: ${rects.nodes} DOM text node(s) -> ${rects.path}${rects.canvases ? ` (${rects.canvases} canvas: text drawn in it is NOT in the dump)` : ""}`
      : `[web-capture] element rects ABSENT: ${rects.why}`,
  );
  console.log(
    `[web-capture] adapter: ${adapter?.label ?? "unknown"}${adapter?.software ? " — a look, not a perf or GPU-fidelity reference" : ""}`,
  );
  // Bounded output: keep the newest N captures in the runner's own folder. N is the one
  // screenshot-retention setting (the env key, else Art Studio Settings, else 200; 0 = keep all).
  const keep = screenshotRetention(HARNESS_ROOT);
  const pruned = pruneCaptures(SCREENSHOTS_WEB_DIR, { keep, protect: [pngPath] });
  if (pruned.removed)
    console.log(
      `[web-capture] retention: removed ${pruned.removed} older capture(s); keeping the newest ${keep} (${RETENTION_ENV} or Art Studio Settings)`,
    );
  console.log(`[web-capture] ${pixel.ok ? "PASS" : "FAIL"}: ${pixel.reason ?? "ok"}`);
  console.log(pngPath); // MUST be the last stdout line — callers read this directly
  process.exit(pixel.ok ? 0 : 1);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  withPipelineEvent("run-web-capture", main, { untilExit: true }).catch((e) => {
    console.error(String(e.stack || e));
    process.exit(1);
  });
}
