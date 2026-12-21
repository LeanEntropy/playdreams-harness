// run-capture-cli — the CLI driver for run-capture.mjs, split out for the 300-line cap. run-capture.mjs's
// entry guard delegates here; the library (runCapture, captureArgs, checkCaptureDims, parse*) stays there
// and is imported back. `main` parses argv, runs a capture, applies the pixel/dimension floors and
// records the verify artifact (bound to the source revision via stampFreshness's provenance path).
// Flags: --width --height --store-dims --on-ready --after-seconds --burst --game-arg --user-arg
// (also --ready-timeout --fixed-fps --interval-frames --timeout-ms --import-timeout-ms --isolate-user)
import "./lib/script-run.mjs";
import path from "node:path";
import { stampCaptureSidecar } from "./capture-provenance.mjs";
import { readFeatureId, stampFreshness, writeVerifyRecord } from "./feature-verify-record.mjs";
import { readConfig, resolveGameRoot } from "./game-dir.mjs";
import { godotRectsStatus } from "./lib/capture-rects.mjs";
import { pinnedCanvas, projectViewportSize, sizeNote } from "./lib/capture-size.mjs";
import { captureTimeoutMs } from "./lib/capture-timeout.mjs";
import { loadEnvInto } from "./lib/env-layers.mjs";
import { captureUserDirFn } from "./lib/isolated-user-dir.mjs";
import { recordIsolationValidation } from "./lib/isolation-validation.mjs";
import { guardRunnerCli, parseRunnerArgs } from "./lib/runner-cli.mjs";
import { declareOutcome, installCrashGuard, runnerOutcome } from "./lib/verdict-outcome.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { judgePngFile } from "./pixel-verdict.mjs";
import { checkCaptureDims, runCapture } from "./run-capture.mjs";
import { EXIT } from "./verdict.mjs";

const CAPTURE_USAGE =
  "usage: run-capture.mjs --shot <id> [--project <dir>] [--tag <suffix>]   (a named shot from shots.json; --shot --help)\n" +
  "       run-capture.mjs <scene> <label> [afterFrames] [--on-ready [--ready-timeout S]] [--after-seconds S] [--fixed-fps N] [--burst N] [--interval-frames M] [--width W --height H [--store-dims]] [--timeout-ms N] [--import-timeout-ms N] [--isolate-user] [--game-arg X]... [--user-arg X]...\n" +
  "  --shared-user uses real saves. By default each run gets a private user://.\n" +
  "  --timeout-ms: runner budget; default max(45 s, ready-timeout + after-seconds + 30 s)\n" +
  "  --import-timeout-ms: the import warmup's own budget (default 600 s; runs only on a stale cache)\n" +
  "  --width/--height: the window size; default = the project's own viewport + handheld orientation\n" +
  "  --store-dims: the PNG MUST be exactly W x H (a scene that pins its own canvas then fails)\n" +
  "  --game-arg X: one project flag per occurrence, passed as plain argv (OS.get_cmdline_args())\n" +
  "  --user-arg X: one value per occurrence, passed after `--` (OS.get_cmdline_user_args())";

const BOOLEANS = ["on-ready", "isolate-user", "shared-user", "store-dims"];
const VALUES = [
  "width",
  "height",
  "ready-timeout",
  "after-seconds",
  "fixed-fps",
  "burst",
  "interval-frames",
];
// The autoload's own `--capture-*` spellings, answered with what replaces them on the runner (I002).
const CAPTURE_SPELLINGS = {
  capture: "pass the label as the second positional (<label>)",
  "capture-after-frames": "pass the frame count as the third positional ([afterFrames])",
  "capture-size": "use --width W --height H",
  "capture-burst-interval": "use --interval-frames",
};

/** The hint an unknown flag carries: the runner flag for a `--capture-*` spelling, else --game-arg. */
export function suggestCaptureFlag(name, raw) {
  if (name === "capture" || name.startsWith("capture-")) {
    if (Object.hasOwn(CAPTURE_SPELLINGS, name)) return CAPTURE_SPELLINGS[name];
    const bare = name.slice("capture-".length);
    if (BOOLEANS.includes(bare) || VALUES.includes(bare)) return `use --${bare}`;
    return "the --capture-* flags belong to the Screenshot autoload; see --help for the runner's";
  }
  return `a game flag? pass it as --game-arg ${raw} (or --user-arg ${raw} for get_cmdline_user_args())`;
}

export const CAPTURE_CLI_SPEC = {
  usage: CAPTURE_USAGE,
  booleans: BOOLEANS,
  values: VALUES,
  multi: ["game-arg", "user-arg"],
  // `--user-arg ""` is a real argv element for OS.get_cmdline_user_args(); an empty --game-arg is not
  // a project flag, so it stays rejected.
  allowEmpty: ["user-arg"],
  suggest: suggestCaptureFlag,
  timeout: true,
  importTimeout: true,
};

const POSITIVE_INT = /^[1-9]\d*$/;

// Pure: the size flags' own contract, checked before env loading or any spawn. W and H are positive
// integers given as a PAIR (one alone would silently capture at the project viewport and skip the
// dimension guard), and --store-dims demands both. Returns an error string, or null when valid.
export function captureDimsError(flags) {
  const w = flags.width;
  const h = flags.height;
  for (const [name, v] of [
    ["width", w],
    ["height", h],
  ]) {
    if (v !== undefined && !POSITIVE_INT.test(String(v)))
      return `--${name} must be a positive integer (pixels), got ${v}`;
  }
  if ((w === undefined) !== (h === undefined))
    return `--width and --height go together: got only --${w === undefined ? "height" : "width"}`;
  if (flags["store-dims"] === true && w === undefined)
    return "--store-dims needs --width W --height H (the exact store size to enforce)";
  return null;
}

// Pure: argv -> the runner budget in ms (--timeout-ms wins; otherwise derived from the waits).
export function resolveCaptureTimeout(argv) {
  const p = parseRunnerArgs(argv, CAPTURE_CLI_SPEC);
  const num = (n) => (p.flags[n] !== undefined ? Number(p.flags[n]) : undefined);
  return captureTimeoutMs({
    onReady: p.flags["on-ready"] === true,
    readyTimeout: num("ready-timeout"),
    afterSeconds: num("after-seconds"),
    override: p.timeoutMs ?? undefined,
  });
}

// The floors over a settled capture, in place. Blank/low-variance gate: a "saved" screenshot that is
// actually black or empty is a failed capture (bundled zero-dep decoder — ALWAYS runs; an undecodable
// file is "unverified", never a silent pass). Burst: judge the LAST frame. Dimension guard: when W x H
// was requested, a PNG of another size is `wrong-size` (an OS window-manager clamp is real) — EXCEPT a
// scene that pins its own canvas (the autoload's size line says canvas != window and the PNG is that
// canvas): then ok with a `sizeNote`, unless --store-dims demands the exact size (I145/I341). The
// exemption also needs the reported WINDOW to be the requested W x H: a clamped window that reports a
// canvas equal to the PNG is a clamp, not a pin.
export function gateCaptureResult(result, { width, height, storeDims = false } = {}) {
  const judgePath = result.pngPath ?? result.pngPaths?.at(-1);
  // An "ok" that saved no frame (a burst done=0) checked nothing: never a pass.
  if (result.status === "ok" && !judgePath) {
    result.status = "unverified";
    result.error = "no frame was saved — nothing to judge";
  }
  if (result.status === "ok" && judgePath) {
    const pv = judgePngFile(judgePath);
    result.pixel = pv;
    if (!pv.ok) {
      result.status = pv.undecodable ? "unverified" : "blank";
      result.error = pv.reason;
    }
  }
  const pinned = pinnedCanvas(result.size);
  if (pinned) result.sizeNote = sizeNote(result.size);
  if (result.status === "ok" && judgePath && width != null && height != null) {
    const dim = checkCaptureDims(judgePath, width, height);
    const { window: win, canvas } = result.size ?? {};
    const isCanvas =
      pinned &&
      win.width === width &&
      win.height === height &&
      dim.width === canvas.width &&
      dim.height === canvas.height;
    if (!dim.ok && !(isCanvas && !storeDims)) {
      result.status = "wrong-size";
      result.error = dim.reason;
    }
  }
  return result;
}

export function main() {
  const argv = process.argv.slice(2);
  // A NAMED shot (<gameDir>/shots.json) is its own runner: run-capture-shot.mjs.
  if (argv.some((a) => a === "--shot" || a.startsWith("--shot=")))
    return import("./run-capture-shot.mjs").then((m) => m.main(argv));
  // help / unknown flag exit here, before env loading or any spawn (I195)
  const p = guardRunnerCli(argv, CAPTURE_CLI_SPEC);
  installCrashGuard("run-capture"); // a throw past here is tool-failed (exit 4), never verdict-no
  const dimsError = captureDimsError(p.flags);
  if (dimsError) {
    console.error(`${dimsError}\n${CAPTURE_USAGE}`);
    process.exit(EXIT.fail);
    return;
  }
  const num = (n) => (p.flags[n] !== undefined ? Number(p.flags[n]) : undefined);
  const [scene, label, afterFramesArg] = p.positional;
  const width = num("width");
  const height = num("height");
  if (!scene || !label) {
    console.log(JSON.stringify({ status: "error", error: CAPTURE_USAGE }));
    process.exit(EXIT.fail);
    return;
  }
  // This script lives at <project>/.playdreams/scripts/run-capture-cli.mjs
  const repoRoot = repoRootFrom(import.meta.url);
  // Harness .env stays at the repo root; the game may live in a subdir
  // (config.gameDir) — default "." keeps projectDir == repoRoot.
  loadEnvInto(repoRoot); // the single config file supplies GODOT_BIN (.env wins over OS env)
  const projectDir = resolveGameRoot(repoRoot);
  const sized = width != null && height != null;
  runCapture({
    godotBin: process.env.GODOT_BIN || "godot",
    projectDir,
    scene,
    label,
    afterFrames: afterFramesArg != null ? Number(afterFramesArg) : undefined,
    // Capture-timing flags (see captureArgs): the readiness signal is the deterministic one.
    afterSeconds: num("after-seconds"),
    onReady: p.flags["on-ready"] === true,
    readyTimeout: num("ready-timeout"),
    fixedFps: num("fixed-fps"),
    burst: num("burst"),
    burstInterval: num("interval-frames"),
    // Each --game-arg is one project flag (plain argv); each --user-arg lands after `--`.
    extraArgs: p.flags["game-arg"] ?? [],
    userArgs: p.flags["user-arg"] ?? [],
    width,
    height,
    // No size asked for: the project's own viewport and orientation (I052), never a fixed default.
    viewSize: sized ? null : projectViewportSize(projectDir),
    timeoutMs: resolveCaptureTimeout(argv),
    // The stale-cache warmup's own budget (default 600 s) — never the capture budget.
    importTimeoutMs: p.importTimeoutMs ?? undefined,
    userDirFn: captureUserDirFn(p.flags, process.env, readConfig(repoRoot)),
  }).then(async (result) => {
    // Emit absolute paths so the caller can open them directly.
    if (result.pngPath) {
      result.pngPath = path.resolve(projectDir, result.pngPath);
      // The element-rects sidecar (<label>.rects.json): diagnostic, so absence is REPORTED, never fatal.
      result.rects = godotRectsStatus(result, projectDir);
    }
    if (result.pngPaths) {
      result.pngPaths = result.pngPaths.map((p) => path.resolve(projectDir, p));
    }
    gateCaptureResult(result, { width, height, storeDims: p.flags["store-dims"] === true });
    const judgePath = result.pngPath ?? result.pngPaths?.at(-1);
    // The honest label: an engine capture; no input is sent, game args can pose the state.
    if (result.status === "ok") {
      const posed = (p.flags["game-arg"] ?? []).length || (p.flags["user-arg"] ?? []).length;
      for (const png of result.pngPaths ?? [result.pngPath].filter(Boolean))
        stampCaptureSidecar(png, {
          origin: "engine-capture",
          input: posed ? "posed" : "none",
          label,
          root: repoRoot,
        });
    }
    // Record the capture ONLY when it actually passed the pixel floor: a blank/undecodable
    // frame must not leave a `capture.pngPath` behind that the Stop gate reads as a pass.
    // (feature-verify.json lives at the REPO root, not under config.gameDir.)
    if (result.status === "ok" && judgePath) {
      const record = stampFreshness(
        {
          pngPath: judgePath,
          label,
          scene,
          pixel: result.pixel,
          ...(result.rects ? { rects: result.rects } : {}),
          ...(result.isolation ? { isolation: result.isolation } : {}),
        },
        { featureId: readFeatureId(repoRoot), root: repoRoot, pngPath: judgePath },
      );
      const w = writeVerifyRecord("capture", record, { root: repoRoot });
      if (!w.ok) console.error(`[run-capture] WARNING: could not record the capture: ${w.error}`);
    }
    if (result.isolation)
      recordIsolationValidation(repoRoot, {
        isolation: result.isolation,
        project: path.basename(projectDir),
        captureOk: result.status === "ok",
      });
    // pass 0 | verdict-no 1 (blank/wrong-size/errored frame) | unverifiable 2 | tool-failed 4.
    result.outcome = runnerOutcome(result);
    console.log(JSON.stringify(result));
    process.exit(
      result.outcome === "pass" ? EXIT.pass : declareOutcome(result.outcome, result.status),
    );
  });
}
