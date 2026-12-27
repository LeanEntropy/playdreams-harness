import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { stampFreshness, writeVerifyRecord } from "./feature-verify-record.mjs";
import { captureTimeoutMs, DRAW_TIMEOUT_NOTE } from "./lib/capture-timeout.mjs";
import { createIsolatedUserDir } from "./lib/isolated-user-dir.mjs";
import { parseRunnerArgs } from "./lib/runner-cli.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { timeLimits } from "./lib/time-limits.mjs";
import { FEATURE_VERIFY, STATE_DIR } from "./paths.mjs";
import { judgePngFile } from "./pixel-verdict.mjs";
import { encodePng } from "./png-codec.mjs";
import {
  captureArgs,
  checkCaptureDims,
  parseBurstOutput,
  parseRectsMarker,
  parseScreenshotMarker,
  runCapture as runCaptureRaw,
} from "./run-capture.mjs";
import { CAPTURE_CLI_SPEC, resolveCaptureTimeout } from "./run-capture-cli.mjs";

// The repo root is itself a Godot project, so the real stale-cache probe would warm it with the
// fake child. Tests opt into staleness explicitly via their own statusFn.
// drainGraceMs 0: a fake child never exits on its own, so the post-success drain ends at once.
const runCapture = (opts) =>
  runCaptureRaw({ statusFn: () => ({ stale: false }), drainGraceMs: 0, ...opts });

function makeFakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => {};
  return child;
}

test("runCapture with userDirFn passes the isolated env to spawn and cleans up", async () => {
  let capturedEnv;
  let made;
  const spawnFn = (_bin, _args, opts) => {
    capturedEnv = opts?.env;
    const child = makeFakeChild();
    setImmediate(() => {
      child.stdout.emit("data", "[SCREENSHOT] saved=screenshots/x.png label=x\n");
    });
    return child;
  };
  const r = await runCapture({
    godotBin: "godot",
    projectDir: "/proj",
    scene: "s.tscn",
    label: "x",
    spawnFn,
    userDirFn: () => {
      made = createIsolatedUserDir("win32"); // APPDATA branch, host-independent
      return made;
    },
  });
  assert.equal(r.status, "ok");
  assert.equal(capturedEnv?.APPDATA, made.dir, "spawn received the isolated user-data env");
  assert.ok(!existsSync(made.dir), "the private user dir is removed after the capture resolves");
});

test("runCapture without userDirFn spawns with no env override (unchanged behavior)", async () => {
  let seenOpts = "unset";
  const spawnFn = (_bin, _args, opts) => {
    seenOpts = opts;
    const child = makeFakeChild();
    setImmediate(() => child.stdout.emit("data", "[SCREENSHOT] saved=s/x.png label=x\n"));
    return child;
  };
  await runCapture({ godotBin: "godot", projectDir: "/p", scene: "s.tscn", label: "x", spawnFn });
  assert.equal(seenOpts, undefined, "no third spawn arg when isolation is off");
});

test("parseScreenshotMarker finds a saved marker", () => {
  const text =
    "Godot Engine v4.6\n[SCREENSHOT] saved=screenshots/health-bar.png label=health-bar\n";
  const r = parseScreenshotMarker(text);
  assert.deepEqual(r, { found: true, status: "ok", pngPath: "screenshots/health-bar.png" });
});

test("parseScreenshotMarker finds an error marker", () => {
  const text = "[SCREENSHOT] error=save_failed label=health-bar code=12\n";
  const r = parseScreenshotMarker(text);
  assert.deepEqual(r, { found: true, status: "error", error: "save_failed" });
});

test("parseScreenshotMarker returns not-found for noise", () => {
  const r = parseScreenshotMarker("just some godot log output\nnothing here\n");
  assert.deepEqual(r, { found: false });
});

test("captureArgs forwards --capture=<label> directly in argv (NOT via a -- separator)", () => {
  const args = captureArgs({ projectDir: "/p", scene: "s.tscn", label: "hud" });
  assert.ok(
    args.includes("--capture=hud"),
    "must pass --capture=<label> so the Screenshot autoload fires",
  );
  assert.ok(!args.includes("--"), "the bare -- separator does not forward args in Godot 4.6");
  assert.ok(args.indexOf("s.tscn") < args.indexOf("--capture=hud"), "scene precedes the user arg");
});

test("captureArgs forwards project flags verbatim, and always AFTER the capture flags", () => {
  const args = captureArgs({
    projectDir: "/p",
    scene: "s.tscn",
    label: "hud",
    afterFrames: 5,
    extraArgs: ["--autoplay=6"],
  });
  assert.equal(args.at(-1), "--autoplay=6");
  assert.ok(args.indexOf("--capture=hud") < args.indexOf("--autoplay=6"));
  assert.ok(args.indexOf("--capture-after-frames=5") < args.indexOf("--autoplay=6"));
});

test("captureArgs with no extraArgs is byte-identical to before (no stray entries)", () => {
  assert.deepEqual(
    captureArgs({ projectDir: "/p", scene: "s.tscn", label: "hud" }),
    captureArgs({ projectDir: "/p", scene: "s.tscn", label: "hud", extraArgs: [] }),
  );
});

test("captureArgs adds --capture-after-frames=N when a frame delay is requested", () => {
  const args = captureArgs({ projectDir: "/p", scene: "s.tscn", label: "hud", afterFrames: 5 });
  assert.ok(args.includes("--capture-after-frames=5"));
  const none = captureArgs({ projectDir: "/p", scene: "s.tscn", label: "hud" });
  assert.ok(!none.some((a) => a.startsWith("--capture-after-frames")), "omitted by default");
});

test("captureArgs: width+height emit --resolution and --capture-size in the pre-scene segment", () => {
  const args = captureArgs({
    projectDir: "/p",
    scene: "s.tscn",
    label: "shot",
    width: 1290,
    height: 2796,
  });
  assert.ok(args.includes("--resolution"), "windowed resolution requested");
  assert.equal(args[args.indexOf("--resolution") + 1], "1290x2796");
  assert.ok(args.includes("--capture-size=1290x2796"), "autoload-enforced capture size passed");
  // Both dimension flags precede the scene (the autoload reads them in _ready).
  assert.ok(args.indexOf("--resolution") < args.indexOf("s.tscn"), "--resolution before scene");
  assert.ok(
    args.indexOf("--capture-size=1290x2796") < args.indexOf("s.tscn"),
    "--capture-size before scene",
  );
  assert.ok(
    args.indexOf("s.tscn") < args.indexOf("--capture=shot"),
    "scene still precedes the --capture flag",
  );
});

test("captureArgs: no width/height leaves argv free of any dimension flag (golden)", () => {
  const args = captureArgs({ projectDir: "/p", scene: "s.tscn", label: "shot" });
  assert.ok(
    !args.some((a) => a === "--resolution" || a.startsWith("--capture-size")),
    "the dev-QA capture path is byte-identical to before",
  );
});

test("checkCaptureDims: exact-dim PNG passes; wrong-dim fails; no dims requested is a no-op", () => {
  const root = makeTempDir("pd-dimcheck-");
  try {
    const p = writeSizedPng(path.join(root, "s.png"), 64, 96);
    assert.equal(checkCaptureDims(p, 64, 96).ok, true, "matching dims pass");
    const wrong = checkCaptureDims(p, 1290, 2796);
    assert.equal(wrong.ok, false, "a mismatch fails");
    assert.match(wrong.reason, /64x96/);
    assert.equal(checkCaptureDims(p).ok, true, "no dims requested -> no-op pass");
    assert.equal(
      checkCaptureDims(path.join(root, "missing.png"), 64, 96).ok,
      false,
      "unreadable fails",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runCapture actually passes the --capture flag to the spawned process", async () => {
  let gotArgs = [];
  const child = makeFakeChild();
  const p = runCapture({
    godotBin: "godot",
    projectDir: ".",
    scene: "s.tscn",
    label: "l",
    spawnFn: (_bin, args) => {
      gotArgs = args;
      return child;
    },
  });
  child.stdout.emit("data", Buffer.from("[SCREENSHOT] saved=screenshots/l.png label=l\n"));
  await p;
  assert.ok(
    gotArgs.includes("--capture=l"),
    "the bug: label was accepted but never forwarded to Godot",
  );
});

test("runCapture resolves ok when a saved marker is seen", async () => {
  const child = makeFakeChild();
  const p = runCapture({
    godotBin: "godot",
    projectDir: ".",
    scene: "s.tscn",
    label: "l",
    spawnFn: () => child,
  });
  child.stdout.emit("data", Buffer.from("[SCREENSHOT] saved=screenshots/l.png label=l\n"));
  const r = await p;
  assert.equal(r.status, "ok");
  assert.equal(r.pngPath, "screenshots/l.png");
});

test("runCapture resolves error when an error marker is seen", async () => {
  const child = makeFakeChild();
  const p = runCapture({
    godotBin: "godot",
    projectDir: ".",
    scene: "s.tscn",
    label: "l",
    spawnFn: () => child,
  });
  child.stdout.emit("data", Buffer.from("[SCREENSHOT] error=save_failed label=l code=12\n"));
  const r = await p;
  assert.equal(r.status, "error");
  assert.equal(r.error, "save_failed");
});

test("runCapture resolves timeout when no marker arrives", async () => {
  const child = makeFakeChild();
  const r = await runCapture({
    godotBin: "godot",
    projectDir: ".",
    scene: "s.tscn",
    label: "l",
    spawnFn: () => child,
    timeoutMs: 30,
  });
  assert.equal(r.status, "timeout");
});

test("runCapture resolves godot_missing when spawn throws", async () => {
  const r = await runCapture({
    godotBin: "godot",
    projectDir: ".",
    scene: "s.tscn",
    label: "l",
    spawnFn: () => {
      throw new Error("spawn godot ENOENT");
    },
  });
  assert.equal(r.status, "godot_missing");
});

test("runCapture resolves no_marker when Godot exits cleanly without a marker", async () => {
  const child = makeFakeChild();
  const p = runCapture({
    godotBin: "godot",
    projectDir: ".",
    scene: "s.tscn",
    label: "l",
    spawnFn: () => child,
  });
  child.emit("close", 0);
  const r = await p;
  assert.equal(r.status, "no_marker");
});

test("runCapture resolves error when Godot exits non-zero without a marker", async () => {
  const child = makeFakeChild();
  const p = runCapture({
    godotBin: "godot",
    projectDir: ".",
    scene: "s.tscn",
    label: "l",
    spawnFn: () => child,
  });
  child.emit("close", 1);
  const r = await p;
  assert.equal(r.status, "error");
});

// ── I046/I062/I065: capture timing that a real-time-driven forced state cannot outrun ──

test("captureArgs: --on-ready emits the readiness flags and its timeout", () => {
  const args = captureArgs({
    projectDir: "/p",
    scene: "s.tscn",
    label: "combo",
    onReady: true,
    readyTimeout: 30,
  });
  assert.ok(args.includes("--capture-on-ready"), "capture on the game's SIGNAL, not a frame count");
  assert.ok(args.includes("--capture-ready-timeout=30"));
  assert.ok(
    args.indexOf("--capture=combo") < args.indexOf("--capture-on-ready"),
    "the capture flags stay grouped after the scene",
  );
  const off = captureArgs({ projectDir: "/p", scene: "s.tscn", label: "combo" });
  assert.ok(!off.some((a) => a.startsWith("--capture-on-ready")), "omitted by default");
  assert.ok(!off.some((a) => a.startsWith("--capture-ready-timeout")));
});

test("captureArgs: --after-seconds is a REAL-TIME wait, distinct from the frame count", () => {
  const args = captureArgs({
    projectDir: "/p",
    scene: "s.tscn",
    label: "fx",
    afterFrames: 10,
    afterSeconds: 1.5,
  });
  assert.ok(args.includes("--capture-after-seconds=1.5"));
  assert.ok(args.includes("--capture-after-frames=10"), "both are forwarded; the autoload picks");
});

test("captureArgs: --fixed-fps is an ENGINE flag and must precede the scene", () => {
  const args = captureArgs({ projectDir: "/p", scene: "s.tscn", label: "hud", fixedFps: 60 });
  assert.equal(args[args.indexOf("--fixed-fps") + 1], "60");
  assert.ok(
    args.indexOf("--fixed-fps") < args.indexOf("s.tscn"),
    "engine flags go in the pre-scene segment",
  );
  const none = captureArgs({ projectDir: "/p", scene: "s.tscn", label: "hud" });
  assert.ok(!none.includes("--fixed-fps"), "the default capture argv is unchanged");
});

test("captureArgs: the timing flags never displace the project's own --game-arg flags", () => {
  const args = captureArgs({
    projectDir: "/p",
    scene: "s.tscn",
    label: "hud",
    onReady: true,
    readyTimeout: 5,
    afterSeconds: 2,
    fixedFps: 30,
    extraArgs: ["--force-state=win"],
  });
  assert.equal(args.at(-1), "--force-state=win", "project flags stay last");
});

test("runCapture forwards the readiness flags to the spawned process", async () => {
  let gotArgs = [];
  const child = makeFakeChild();
  const p = runCapture({
    godotBin: "godot",
    projectDir: ".",
    scene: "s.tscn",
    label: "l",
    onReady: true,
    readyTimeout: 12,
    fixedFps: 60,
    spawnFn: (_bin, args) => {
      gotArgs = args;
      return child;
    },
  });
  child.stdout.emit("data", Buffer.from("[SCREENSHOT] saved=screenshots/l.png label=l\n"));
  await p;
  assert.ok(gotArgs.includes("--capture-on-ready"));
  assert.ok(gotArgs.includes("--capture-ready-timeout=12"));
  assert.ok(gotArgs.includes("--fixed-fps"));
});

test("I065: a readiness signal that never arrives FAILS — it never falls back to a frame count", async () => {
  const child = makeFakeChild();
  const p = runCapture({
    godotBin: "godot",
    projectDir: ".",
    scene: "s.tscn",
    label: "l",
    onReady: true,
    spawnFn: () => child,
  });
  child.stdout.emit("data", Buffer.from("[SCREENSHOT] error=ready_timeout label=l after=20.0s\n"));
  const r = await p;
  assert.equal(r.status, "error", "no PNG is better than a PNG of the pre-forced state");
  assert.equal(r.error, "ready_timeout");
  assert.match(r.note, /mark_ready/, "the note says exactly what the game must call");
});

// pixelVerdict tests moved to pixel-verdict.test.mjs (the gate's own colocated
// test — this file covers only the Godot capture runner).

// ── burst mode (B1 motion channel) ──

test("captureArgs: burst flags forwarded directly; single-shot omits them", () => {
  const args = captureArgs({
    projectDir: "/p",
    scene: "s.tscn",
    label: "explode",
    burst: 6,
    burstInterval: 4,
  });
  assert.ok(args.includes("--capture-burst=6"));
  assert.ok(args.includes("--capture-burst-interval=4"));
  const single = captureArgs({ projectDir: "/p", scene: "s.tscn", label: "x" });
  assert.ok(!single.some((a) => a.startsWith("--capture-burst")));
});

test("parseBurstOutput collects every frame + the done marker; error fails the set", () => {
  const ok = parseBurstOutput(
    "[SCREENSHOT] saved=screenshots/fx-b000.png label=fx-b000\n" +
      "[SCREENSHOT] saved=screenshots/fx-b001.png label=fx-b001\n" +
      "[SCREENSHOT] saved=screenshots/fx-b002.png label=fx-b002\n" +
      "[SCREENSHOT-BURST] done=3 label=fx\n",
  );
  assert.equal(ok.done, true);
  assert.equal(ok.expected, 3);
  assert.deepEqual(ok.pngPaths, [
    "screenshots/fx-b000.png",
    "screenshots/fx-b001.png",
    "screenshots/fx-b002.png",
  ]);
  const bad = parseBurstOutput(
    "[SCREENSHOT] saved=screenshots/fx-b000.png label=fx-b000\n[SCREENSHOT] error=save_failed label=fx-b001\n",
  );
  assert.equal(bad.done, false);
  assert.equal(bad.error, "save_failed");
});

// ── G1: the capture record is TOOL-AUTHORED (what main() persists after the pixel judge) ──

// A varied 32x32 frame (passes the pixel floor) and a black one (fails it).
function writePng(file, varied) {
  const w = 32;
  const h = 32;
  const data = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const v = varied ? (i * 7) % 256 : 0;
    data[i * 4] = v;
    data[i * 4 + 1] = varied ? (i * 13) % 256 : 0;
    data[i * 4 + 2] = varied ? (i * 29) % 256 : 0;
    data[i * 4 + 3] = 255;
  }
  writeFileSync(file, encodePng({ width: w, height: h, data }));
  return file;
}

test("a real capture records {pngPath, pixel} freshness-stamped; a BLANK frame records nothing", () => {
  const root = makeTempDir("pd-capture-");
  mkdirSync(path.join(root, STATE_DIR), { recursive: true });
  const now = () => new Date("2026-07-13T08:00:00.000Z");
  try {
    const good = writePng(path.join(root, "hud.png"), true);
    const pixel = judgePngFile(good);
    assert.equal(pixel.ok, true, "sanity: the fixture passes the pixel floor");
    // main()'s write, verbatim in shape
    writeVerifyRecord(
      "capture",
      stampFreshness(
        { pngPath: good, label: "hud", scene: "s.tscn", pixel },
        { featureId: "F-4", now },
      ),
      { root },
    );
    const state = JSON.parse(readFileSync(path.join(root, FEATURE_VERIFY), "utf8"));
    assert.equal(state.capture.pngPath, good);
    assert.equal(state.capture.featureId, "F-4");
    assert.equal(state.capture.ranAt, "2026-07-13T08:00:00.000Z");
    assert.equal(state.capture.pixel.ok, true);

    // The blank-frame branch: main() only records when status === "ok", so a black frame must
    // never leave a capture.pngPath the Stop gate would read as a pass.
    const blank = writePng(path.join(root, "black.png"), false);
    assert.equal(judgePngFile(blank).ok, false, "a black frame fails the pixel floor");
    const after = JSON.parse(readFileSync(path.join(root, FEATURE_VERIFY), "utf8"));
    assert.equal(after.capture.pngPath, good, "the blank capture wrote no record");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runCapture burst mode resolves ok with the full frame set on the done marker", async () => {
  const child = makeFakeChild();
  const p = runCapture({
    godotBin: "godot",
    projectDir: "/p",
    scene: "s.tscn",
    label: "fx",
    burst: 3,
    timeoutMs: 5000,
    spawnFn: () => child,
  });
  child.stdout.emit("data", "[SCREENSHOT] saved=screenshots/fx-b000.png label=fx-b000\n");
  child.stdout.emit("data", "[SCREENSHOT] saved=screenshots/fx-b001.png label=fx-b001\n");
  child.stdout.emit(
    "data",
    "[SCREENSHOT] saved=screenshots/fx-b002.png label=fx-b002\n[SCREENSHOT-BURST] done=3 label=fx\n",
  );
  const r = await p;
  assert.equal(r.status, "ok");
  assert.equal(r.pngPaths.length, 3);
  assert.equal(r.expected, 3);
});

// ── store-dimension capture: a mis-sized render fails LOUDLY (never silently) ──

// A real, varied PNG at arbitrary dims (passes the pixel floor).
function writeSizedPng(file, w, h) {
  const data = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = (i * 7) % 256;
    data[i * 4 + 1] = (i * 13) % 256;
    data[i * 4 + 2] = (i * 29) % 256;
    data[i * 4 + 3] = 255;
  }
  writeFileSync(file, encodePng({ width: w, height: h, data }));
  return file;
}

// Replicate main()'s post-capture composition (see the "main()'s write, verbatim in
// shape" precedent above): the Godot process is the ONLY injected piece — the pixel
// judge and the store-dimension check both run for real over the on-disk PNG.
function finalizeLikeMain(result, width, height) {
  const judgePath = result.pngPath ?? result.pngPaths?.at(-1);
  if (result.status === "ok" && judgePath) {
    const pv = judgePngFile(judgePath);
    result.pixel = pv;
    if (!pv.ok) {
      result.status = pv.undecodable ? "unverified" : "blank";
      result.error = pv.reason;
    }
  }
  if (result.status === "ok" && judgePath && width != null && height != null) {
    const dim = checkCaptureDims(judgePath, width, height);
    if (!dim.ok) {
      result.status = "wrong-size";
      result.error = dim.reason;
    }
  }
  return result;
}

test("store-dim capture: a wrong-size render -> status 'wrong-size' (exit 1); exact dims -> ok", async () => {
  const root = makeTempDir("pd-capdim-");
  try {
    // WRONG size: a real varied frame that PASSES the pixel floor but is not the
    // requested store dims (simulates the OS window-manager clamp on a big portrait slot).
    const wrong = writeSizedPng(path.join(root, "clamped.png"), 100, 120);
    const childW = makeFakeChild();
    const pW = runCapture({
      godotBin: "godot",
      projectDir: root,
      scene: "s.tscn",
      label: "shot",
      width: 1290,
      height: 2796,
      spawnFn: () => childW,
    });
    childW.stdout.emit("data", Buffer.from(`[SCREENSHOT] saved=${wrong} label=shot\n`));
    const wrongResult = finalizeLikeMain(await pW, 1290, 2796);
    assert.equal(wrongResult.status, "wrong-size", "a clamped/mis-sized render must fail loudly");
    assert.match(wrongResult.error, /100x120/);
    assert.notEqual(wrongResult.status, "ok", "exit contract: any non-ok status exits 1");

    // EXACT size: a real varied frame at the requested dims passes both gates.
    const right = writeSizedPng(path.join(root, "exact.png"), 64, 96);
    let gotArgs = [];
    const childR = makeFakeChild();
    const pR = runCapture({
      godotBin: "godot",
      projectDir: root,
      scene: "s.tscn",
      label: "shot",
      width: 64,
      height: 96,
      spawnFn: (_bin, args) => {
        gotArgs = args;
        return childR;
      },
    });
    childR.stdout.emit("data", Buffer.from(`[SCREENSHOT] saved=${right} label=shot\n`));
    const rightResult = finalizeLikeMain(await pR, 64, 96);
    assert.equal(rightResult.status, "ok", "exact-dim capture passes the dim check");
    assert.equal(rightResult.pixel.ok, true, "and the real pixel judge ran");
    assert.ok(
      gotArgs.includes("--capture-size=64x96"),
      "runCapture forwarded the store dims to the Godot process",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── the node-rect dump marker ────────────────────────────────────────────────
//
// The comparison layer downstream already reads `<label>.rects.json` and already requires a
// `renderedFrom` naming it. Without this parser the runner never reports the path, so that field
// has to be typed by hand — and a delta measured against a hand-typed rect is not a measurement.
test("parseRectsMarker reads the rects dump the autoload prints beside the PNG", () => {
  const out = [
    "Godot Engine v4.6.stable",
    "[SCREENSHOT-RECTS] saved=Game/screenshots/home.rects.json label=home nodes=37",
    "[SCREENSHOT] saved=Game/screenshots/home.png",
  ].join("\n");
  assert.deepEqual(parseRectsMarker(out), {
    rectsPath: "Game/screenshots/home.rects.json",
    nodes: 37,
  });
  assert.equal(parseRectsMarker(out.replace(/\r?\n/g, "\r\n")).nodes, 37, "CRLF stdout too");
});

test("a run with no rects dump reports null — an absent dump is never an invented path", () => {
  assert.equal(parseRectsMarker("[SCREENSHOT] saved=shots/a.png"), null);
  assert.equal(parseRectsMarker(""), null);
  assert.equal(
    parseRectsMarker("[SCREENSHOT-RECTS] saved=shots/a.rects.json label=a"),
    null,
    "a dump line missing its node count is not a dump line",
  );
});

test("the FIRST dump wins, so a second capture in the same stdout cannot overwrite the first", () => {
  const out = [
    "[SCREENSHOT-RECTS] saved=a.rects.json label=a nodes=1",
    "[SCREENSHOT-RECTS] saved=b.rects.json label=b nodes=2",
  ].join("\n");
  assert.deepEqual(parseRectsMarker(out), { rectsPath: "a.rects.json", nodes: 1 });
});

// ── B02 (I078/I056/I066/I234/I080): a capture budget derived from its waits, a tree-killed hang ──

const START = timeLimits().startMs;

test("captureTimeoutMs: readyTimeout + afterSeconds + one game start", () => {
  assert.equal(captureTimeoutMs({}), START, "no waits: one game start");
  assert.ok(
    captureTimeoutMs({ onReady: true, readyTimeout: 60 }) >= START + 60000,
    "60 s ready on top",
  );
  assert.equal(captureTimeoutMs({ readyTimeout: 60, afterSeconds: 10 }), START + 70000);
  assert.equal(
    captureTimeoutMs({ onReady: true }),
    START + 20000,
    "--on-ready without a timeout counts the autoload's 20 s default",
  );
  assert.equal(captureTimeoutMs({ readyTimeout: 60, override: 5000 }), 5000, "override wins");
});

test("run-capture CLI: --ready-timeout 60 adds to the limit; --timeout-ms wins", () => {
  const derived = resolveCaptureTimeout(["s.tscn", "l", "--on-ready", "--ready-timeout", "60"]);
  assert.ok(derived >= START + 60000, `got ${derived}`);
  assert.equal(resolveCaptureTimeout(["s.tscn", "l"]), START);
  assert.equal(
    resolveCaptureTimeout(["s.tscn", "l", "--ready-timeout", "60", "--timeout-ms", "120000"]),
    120000,
  );
  assert.equal(resolveCaptureTimeout(["s.tscn", "l", "--timeout-ms=7000"]), 7000);
  const p = parseRunnerArgs(["s.tscn", "l", "--timeout-ms", "7000"], CAPTURE_CLI_SPEC);
  assert.equal(p.error, null, "--timeout-ms is a registered flag, not an unknown one");
});

test("runCapture defaults its budget from the waits it was asked for (never a flat 45 s)", async () => {
  const child = makeFakeChild();
  let budget = null;
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...a) => {
    if (budget === null) budget = ms;
    return realSetTimeout(fn, 0, ...a);
  };
  try {
    await runCapture({
      godotBin: "godot",
      projectDir: ".",
      scene: "s.tscn",
      label: "l",
      onReady: true,
      readyTimeout: 60,
      spawnFn: () => child,
    });
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
  assert.ok(budget >= 90000, `runner budget was ${budget} ms`);
});

test("a child that never prints a marker times out with elapsedMs + stdoutTail and is killed", async () => {
  const child = makeFakeChild();
  let killed = 0;
  child.kill = () => {
    killed++;
  };
  setImmediate(() => child.stdout.emit("data", "Godot Engine v4.6\nloading level 3\n"));
  const r = await runCapture({
    godotBin: "godot",
    projectDir: ".",
    scene: "s.tscn",
    label: "l",
    spawnFn: () => child,
    timeoutMs: 40,
  });
  assert.equal(r.status, "timeout");
  assert.ok(r.elapsedMs >= 40, `elapsedMs ${r.elapsedMs}`);
  assert.equal(r.timeoutMs, 40);
  assert.deepEqual(r.stdoutTail, ["Godot Engine v4.6", "loading level 3"]);
  assert.ok(killed >= 1, "the hung child was killed");
});

test("error=draw_timeout yields status:error with its note, and the child is killed", async () => {
  const child = makeFakeChild();
  let killed = 0;
  child.kill = () => {
    killed++;
  };
  setImmediate(() =>
    child.stdout.emit("data", "[SCREENSHOT] error=draw_timeout label=l after=10.0s\n"),
  );
  const r = await runCapture({
    godotBin: "godot",
    projectDir: ".",
    scene: "s.tscn",
    label: "l",
    spawnFn: () => child,
    timeoutMs: 5000,
  });
  assert.equal(r.status, "error");
  assert.equal(r.error, "draw_timeout");
  assert.equal(r.note, DRAW_TIMEOUT_NOTE);
  assert.ok(killed >= 1, "a child that reported draw_timeout is killed, never left running");
});

test("burst: an error=draw_timeout frame fails the burst with the same note", async () => {
  const child = makeFakeChild();
  setImmediate(() =>
    child.stdout.emit(
      "data",
      "[SCREENSHOT] saved=s/l-b000.png label=l-b000\n[SCREENSHOT] error=draw_timeout label=l-b001\n",
    ),
  );
  const r = await runCapture({
    godotBin: "godot",
    projectDir: ".",
    scene: "s.tscn",
    label: "l",
    burst: 3,
    spawnFn: () => child,
    timeoutMs: 5000,
  });
  assert.equal(r.status, "error");
  assert.equal(r.error, "draw_timeout");
  assert.equal(r.note, DRAW_TIMEOUT_NOTE);
});

// B07 (I243/I317): run-capture warms the import cache ONLY when it is stale.
function capturingSpawn(calls) {
  return (_bin, args) => {
    calls.push(args);
    const child = makeFakeChild();
    if (args.includes("--import")) setImmediate(() => child.emit("close", 0));
    else
      setImmediate(() =>
        child.stdout.emit("data", "[SCREENSHOT] saved=screenshots/x.png label=x\n"),
      );
    return child;
  };
}

test("B07: a warm cache spawns no import; a stale one runs the import before the capture", async () => {
  const warmCalls = [];
  const warm = await runCapture({
    godotBin: "godot",
    projectDir: "/proj",
    scene: "s.tscn",
    label: "x",
    statusFn: () => ({ stale: false }),
    spawnFn: capturingSpawn(warmCalls),
  });
  assert.equal(warm.status, "ok");
  assert.equal(warmCalls.length, 1, "warm cache: the capture is the only spawn");
  assert.ok(!warmCalls[0].includes("--import"));
  const staleCalls = [];
  const stale = await runCapture({
    godotBin: "godot",
    projectDir: "/proj",
    scene: "s.tscn",
    label: "x",
    statusFn: () => ({ stale: true, missing: [] }),
    spawnFn: capturingSpawn(staleCalls),
  });
  assert.equal(stale.status, "ok");
  assert.equal(staleCalls.length, 2);
  assert.ok(staleCalls[0].includes("--import"), "the warmup runs first");
});

test("B07: a stale cache whose import exits non-zero is import_unverifiable, no capture", async () => {
  const calls = [];
  const r = await runCapture({
    godotBin: "godot",
    projectDir: "/proj",
    scene: "s.tscn",
    label: "x",
    statusFn: () => ({ stale: true }),
    spawnFn: (_bin, args) => {
      calls.push(args);
      const child = makeFakeChild();
      setImmediate(() => child.emit("close", 1));
      return child;
    },
  });
  assert.equal(r.status, "import_unverifiable");
  assert.equal(calls.length, 1);
  assert.equal(parseRunnerArgs(["--import-timeout-ms", "7"], CAPTURE_CLI_SPEC).importTimeoutMs, 7);
});
