// B09 — the run-capture CLI contract (I002 I045 I050 I051 I052 I114 I145 I159 I183 I187 I214 I330
// I341): flags are parsed strictly (a `--capture-*` spelling names the runner flag that replaces it,
// a bare game flag is told to use --game-arg), every repeated --game-arg value survives, --user-arg
// lands after `--`, the autoload's size marker is reported (never invented), a scene that pins its
// own canvas is ok with a sizeNote unless store dims were requested, and the default window size
// comes from the project's own viewport + orientation.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseSizeMarker } from "./lib/capture-markers.mjs";
import { projectViewportSize } from "./lib/capture-size.mjs";
import { parseRunnerArgs } from "./lib/runner-cli.mjs";
import { spawnSmokeChild } from "./lib/smoke-child.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";
import { captureArgs, runCapture as runCaptureRaw } from "./run-capture.mjs";
import { CAPTURE_CLI_SPEC, captureDimsError, gateCaptureResult } from "./run-capture-cli.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const runCapture = (opts) =>
  runCaptureRaw({ statusFn: () => ({ stale: false }), drainGraceMs: 0, ...opts });

function fakeChild() {
  const c = new EventEmitter();
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.kill = () => true;
  return c;
}

// ── flag parsing ─────────────────────────────────────────────────────────────

test("repeated --game-arg keeps EVERY value (I187), each flag collecting exactly one", () => {
  const p = parseRunnerArgs(
    ["s.tscn", "lbl", "--game-arg", "--stage=2", "--game-arg=--seed=7", "--game-arg", "-v"],
    CAPTURE_CLI_SPEC,
  );
  assert.equal(p.error, null);
  assert.deepEqual(p.positional, ["s.tscn", "lbl"]);
  assert.deepEqual(p.flags["game-arg"], ["--stage=2", "--seed=7", "-v"]);
});

test("a flag after one --game-arg value is parsed as a runner flag, not swallowed", () => {
  const p = parseRunnerArgs(["s", "l", "--game-arg", "--a=1", "--on-ready"], CAPTURE_CLI_SPEC);
  assert.equal(p.error, null);
  assert.deepEqual(p.flags["game-arg"], ["--a=1"]);
  assert.equal(p.flags["on-ready"], true);
});

test("--capture-ready-timeout=5 is rejected and names --ready-timeout (I002)", () => {
  const p = parseRunnerArgs(["s", "l", "--capture-ready-timeout=5"], CAPTURE_CLI_SPEC);
  assert.match(p.error, /--capture-ready-timeout/);
  assert.match(p.error, /use --ready-timeout/);
  assert.match(
    parseRunnerArgs(["s", "l", "--capture-size=9x9"], CAPTURE_CLI_SPEC).error,
    /--width/,
  );
});

test("a bare game flag is rejected with a hint to use --game-arg (I214)", () => {
  const p = parseRunnerArgs(["s", "l", "--stage-run-at=wipe"], CAPTURE_CLI_SPEC);
  assert.match(p.error, /unknown flag: --stage-run-at=wipe/);
  assert.match(p.error, /--game-arg --stage-run-at=wipe/);
});

test("--user-arg values land after a bare `--`, after every capture and game flag (I050/I330)", () => {
  const args = captureArgs({
    projectDir: "/p",
    scene: "s.tscn",
    label: "x",
    onReady: true,
    extraArgs: ["--stage=2"],
    userArgs: ["--rig=wipe", "fast"],
  });
  const sep = args.indexOf("--");
  assert.ok(sep > 0, "a bare -- separator is emitted");
  assert.deepEqual(args.slice(sep + 1), ["--rig=wipe", "fast"]);
  assert.ok(args.indexOf("--capture=x") < sep && args.indexOf("--stage=2") < sep);
  assert.ok(!captureArgs({ projectDir: "/p", scene: "s", label: "x" }).includes("--"));
});

function fakeGodot() {
  const dir = makeTempDir("capture-contract-");
  const marker = path.join(dir, "godot-was-spawned");
  const win = process.platform === "win32";
  const bin = path.join(dir, win ? "godot.cmd" : "godot.sh");
  writeFileSync(
    bin,
    win ? `@echo off\r\necho x > "${marker}"\r\n` : `#!/bin/sh\necho x > "${marker}"\n`,
  );
  if (!win) chmodSync(bin, 0o755);
  return { bin, marker, dir };
}

function runCli(args, godotBin, cwd) {
  try {
    execFileSync(process.execPath, [path.join(here, "run-capture.mjs"), ...args], {
      windowsHide: true,
      cwd,
      env: { ...spawnEnvForTests(), GODOT_BIN: godotBin },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30000,
    });
    return { code: 0, stderr: "" };
  } catch (e) {
    return { code: e.status, stderr: String(e.stderr ?? "") };
  }
}

for (const [flag, hint] of [
  ["--capture-ready-timeout=5", /--ready-timeout/],
  ["--level=3", /--game-arg/],
]) {
  test(`CLI: ${flag} exits 1, says ${hint}, and never spawns Godot`, () => {
    const f = fakeGodot();
    const r = runCli(["s.tscn", "lbl", flag], f.bin, f.dir);
    assert.equal(r.code, 1);
    assert.match(r.stderr, hint);
    assert.equal(existsSync(f.marker), false, "Godot must not be spawned");
  });
}

// ── size marker ──────────────────────────────────────────────────────────────

test("parseSizeMarker: valid, malformed and absent (absent/malformed -> null, never invented)", () => {
  assert.deepEqual(
    parseSizeMarker("x\n[SCREENSHOT-SIZE] window=810x1800 canvas=1280x720 scale=2.0\n"),
    { window: { width: 810, height: 1800 }, canvas: { width: 1280, height: 720 }, scale: 2 },
  );
  assert.equal(parseSizeMarker("[SCREENSHOT-SIZE] window=810x canvas=1x1 scale=1"), null);
  assert.equal(parseSizeMarker("[SCREENSHOT-SIZE] window=8x8 canvas=1x1 scale=abc"), null);
  assert.equal(parseSizeMarker("[SCREENSHOT] saved=s/x.png label=x"), null);
});

test("an ok run reports the size marker and carries the FULL stdout, not a tail (I183/I051)", async () => {
  const c = fakeChild();
  const p = runCapture({
    godotBin: "g",
    projectDir: "/p",
    scene: "s",
    label: "x",
    spawnFn: () => c,
  });
  const pre = Array.from({ length: 60 }, (_, i) => `[RIG] line ${i}`).join("\n");
  c.stdout.emit(
    "data",
    `${pre}\n[SCREENSHOT-SIZE] window=720x1280 canvas=720x1280 scale=1.0\n[SCREENSHOT] saved=s/x.png label=x\n`,
  );
  const r = await p;
  assert.equal(r.status, "ok");
  assert.match(r.stdout, /\[RIG\] line 0\n/);
  assert.match(r.stdout, /\[RIG\] line 59\n/);
  // stdoutTail rides on EVERY result, not only a timeout, so a reader of the tail never misses.
  assert.ok(r.stdoutTail.includes("[RIG] line 59"));
  assert.ok(!r.stdoutTail.includes("[RIG] line 0"));
  assert.deepEqual(r.size.canvas, { width: 720, height: 1280 });
  assert.equal(r.size.scale, 1);
});

test("no_marker and godot_missing results carry stdoutTail too", async () => {
  const c = fakeChild();
  const p = runCapture({
    godotBin: "g",
    projectDir: "/p",
    scene: "s",
    label: "x",
    spawnFn: () => c,
  });
  c.stdout.emit("data", "[RIG] quit early\n");
  c.emit("close", 0);
  const r = await p;
  assert.equal(r.status, "no_marker");
  assert.deepEqual(r.stdoutTail, ["[RIG] quit early"]);
  const missing = await runCapture({
    godotBin: "g",
    projectDir: "/p",
    scene: "s",
    label: "x",
    spawnFn: () => {
      throw new Error("ENOENT");
    },
  });
  assert.equal(missing.status, "godot_missing");
  assert.deepEqual(missing.stdoutTail, []);
});

test("an ok run without a size marker reports size: null", async () => {
  const c = fakeChild();
  const p = runCapture({
    godotBin: "g",
    projectDir: "/p",
    scene: "s",
    label: "x",
    spawnFn: () => c,
  });
  c.stdout.emit("data", "[SCREENSHOT] saved=s/x.png label=x\n");
  assert.equal((await p).size, null);
});

// ── scene-pinned canvas ──────────────────────────────────────────────────────

function sizedPng(file, w, h) {
  const data = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++)
    data.set([(i * 7) % 256, (i * 13) % 256, (i * 29) % 256, 255], i * 4);
  writeFileSync(file, encodePng({ width: w, height: h, data }));
  return file;
}

const pinned = (png) => ({
  status: "ok",
  pngPath: png,
  size: { window: { width: 40, height: 60 }, canvas: { width: 32, height: 18 }, scale: 1 },
});

test("a scene that pins its own canvas is ok with a sizeNote (I145/I341)", () => {
  const png = sizedPng(path.join(makeTempDir("pin-"), "p.png"), 32, 18);
  const r = gateCaptureResult(pinned(png), { width: 40, height: 60 });
  assert.equal(r.status, "ok", r.error);
  assert.match(r.sizeNote, /32x18/);
});

test("a pinned canvas with --store-dims stays a failure (wrong-size)", () => {
  const png = sizedPng(path.join(makeTempDir("pin-"), "p.png"), 32, 18);
  const r = gateCaptureResult(pinned(png), { width: 40, height: 60, storeDims: true });
  assert.equal(r.status, "wrong-size");
  assert.match(r.sizeNote, /32x18/);
});

test("a mis-sized PNG with no size marker stays wrong-size (a pin is never invented)", () => {
  const png = sizedPng(path.join(makeTempDir("pin-"), "p.png"), 32, 18);
  const r = gateCaptureResult(
    { status: "ok", pngPath: png, size: null },
    { width: 40, height: 60 },
  );
  assert.equal(r.status, "wrong-size");
});

// ── default size from project.godot ──────────────────────────────────────────

function project(display) {
  const dir = makeTempDir("vp-");
  writeFileSync(path.join(dir, "project.godot"), `config_version=5\n\n[display]\n${display}\n`);
  return dir;
}

test("projectViewportSize reads the viewport and honours the handheld orientation (I052)", () => {
  const w = "window/size/viewport_width";
  const h = "window/size/viewport_height";
  assert.deepEqual(projectViewportSize(project(`${w}=1280\n${h}=720`)), {
    width: 1280,
    height: 720,
  });
  assert.deepEqual(
    projectViewportSize(project(`${w}=1280\n${h}=720\nwindow/handheld/orientation=1`)),
    { width: 720, height: 1280 },
  );
  assert.deepEqual(
    projectViewportSize(project(`${w}=720\n${h}=1280\nwindow/handheld/orientation=0`)),
    { width: 1280, height: 720 },
  );
  assert.equal(projectViewportSize(project('window/stretch/mode="canvas_items"')), null);
  assert.equal(projectViewportSize(makeTempDir("vp-none-")), null);
});

test("captureArgs: a viewSize emits --resolution + --capture-size before the scene", () => {
  const args = captureArgs({
    projectDir: "/p",
    scene: "s.tscn",
    label: "x",
    viewSize: { width: 1280, height: 720 },
  });
  assert.equal(args[args.indexOf("--resolution") + 1], "1280x720");
  assert.ok(args.includes("--capture-size=1280x720"));
  assert.ok(args.indexOf("--resolution") < args.indexOf("s.tscn"));
});

// ── terra W5 fixes ───────────────────────────────────────────────────────────

test("captureDimsError: positive-integer W and H, as a pair; --store-dims needs both (#1)", () => {
  assert.equal(captureDimsError({}), null);
  assert.equal(captureDimsError({ width: "720", height: "1280", "store-dims": true }), null);
  assert.match(captureDimsError({ "store-dims": true }), /--store-dims needs --width/);
  assert.match(captureDimsError({ width: "100" }), /got only --width/);
  assert.match(captureDimsError({ height: "100" }), /got only --height/);
  for (const bad of ["abc", "0", "-5", "1.5", "1e3", "07"])
    assert.match(captureDimsError({ width: bad, height: "10" }), /--width must be a positive/);
});

for (const argv of [
  ["--store-dims"],
  ["--width", "100"],
  ["--width", "abc", "--height", "10"],
  ["--width", "0", "--height", "10"],
  ["--width", "--typo", "--height", "720"],
]) {
  test(`CLI: ${argv.join(" ")} exits 1 before any spawn (#1/#2)`, () => {
    const f = fakeGodot();
    const r = runCli(["s.tscn", "lbl", ...argv], f.bin, f.dir);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /--(width|height|store-dims)/);
    assert.equal(existsSync(f.marker), false, "Godot must not be spawned");
  });
}

test("CAPTURE_CLI_SPEC: --user-arg '' is kept, --game-arg '' is rejected (#6)", () => {
  const p = parseRunnerArgs(["s", "l", "--user-arg", "", "--user-arg", "x"], CAPTURE_CLI_SPEC);
  assert.equal(p.error, null);
  assert.deepEqual(p.flags["user-arg"], ["", "x"]);
  const args = captureArgs({ projectDir: "/p", scene: "s", label: "l", userArgs: [""] });
  assert.deepEqual(args.slice(-2), ["--", ""]);
  assert.match(parseRunnerArgs(["s", "l", "--game-arg", ""], CAPTURE_CLI_SPEC).error, /--game-arg/);
});

test("an empty argv element survives a shell-less spawn (Windows quotes it) (#6)", async () => {
  const c = spawnSmokeChild(process.execPath, [
    "-e",
    "process.stdout.write(JSON.stringify(process.argv.slice(1)))",
    "",
    "x",
  ]);
  let out = "";
  c.stdout.on("data", (d) => {
    out += d;
  });
  await new Promise((r) => c.on("close", r));
  assert.deepEqual(JSON.parse(out), ["", "x"]);
});

const sized = (window, png) => ({
  status: "ok",
  pngPath: png,
  size: { window, canvas: { width: 32, height: 18 }, scale: 1 },
});

test("a pinned canvas inside a CLAMPED window is wrong-size, not exempt (#3)", () => {
  const png = sizedPng(path.join(makeTempDir("pin-"), "p.png"), 32, 18);
  const r = gateCaptureResult(sized({ width: 40, height: 50 }, png), { width: 40, height: 60 });
  assert.equal(r.status, "wrong-size");
});

test("a reported canvas equal to the PNG with a foreign window is no pin (#3 spoof)", () => {
  const png = sizedPng(path.join(makeTempDir("pin-"), "p.png"), 32, 18);
  const r = gateCaptureResult(sized({ width: 1, height: 1 }, png), { width: 40, height: 60 });
  assert.equal(r.status, "wrong-size");
});

const sizeLine = (w, c, label) =>
  `[SCREENSHOT-SIZE] window=${w} canvas=${c} scale=1.00${label ? ` label=${label}` : ""}`;
const savedLine = (label) => `[SCREENSHOT] saved=screenshots/${label}.png label=${label}`;

test("parseSizeMarker associates the size line with its shot's label (#4)", () => {
  const text = [
    sizeLine("40x60", "32x18", "fx-b000"),
    savedLine("fx-b000"),
    sizeLine("40x60", "40x60", "fx-b001"),
    savedLine("fx-b001"),
  ].join("\n");
  assert.deepEqual(parseSizeMarker(text, { label: "fx-b001" }).canvas, { width: 40, height: 60 });
  assert.deepEqual(parseSizeMarker(text, { label: "fx-b000" }).canvas, { width: 32, height: 18 });
  assert.equal(parseSizeMarker(text, { label: "nope" }), null);
  // an older autoload prints no label: valid for a single shot only
  const old = `${sizeLine("8x8", "4x4")}\n${savedLine("x")}`;
  assert.deepEqual(parseSizeMarker(old, { label: "x" }).canvas, { width: 4, height: 4 });
  assert.equal(parseSizeMarker(old, { label: "x", allowUnlabelled: false }), null);
  // a malformed line for this shot is not rescued by an earlier valid one
  const bad = `${sizeLine("8x8", "4x4", "x")}\n[SCREENSHOT-SIZE] window=8x canvas=1x1 scale=1 label=x`;
  assert.equal(parseSizeMarker(bad, { label: "x" }), null);
});

test("burst: size is the LAST frame's labelled line; unlabelled lines give null (#4)", async () => {
  const run = async (lines) => {
    const c = fakeChild();
    const p = runCapture({
      godotBin: "g",
      projectDir: "/p",
      scene: "s",
      label: "fx",
      burst: 2,
      spawnFn: () => c,
    });
    c.stdout.emit("data", `${lines.join("\n")}\n[SCREENSHOT-BURST] done=2 label=fx\n`);
    return (await p).size;
  };
  const frames = (l0, l1) => [
    sizeLine("40x60", "32x18", l0),
    savedLine("fx-b000"),
    sizeLine("40x60", "40x60", l1),
    savedLine("fx-b001"),
  ];
  assert.deepEqual((await run(frames("fx-b000", "fx-b001"))).canvas, { width: 40, height: 60 });
  assert.equal(await run(frames(null, null)), null);
});

test("an ok run drains stdout past the marker until the child exits (#5)", async () => {
  const c = fakeChild();
  let kills = 0;
  c.kill = () => {
    kills++;
    return true;
  };
  const p = runCapture({
    godotBin: "g",
    projectDir: "/p",
    scene: "s",
    label: "x",
    spawnFn: () => c,
    drainGraceMs: 5000,
  });
  c.stdout.emit("data", `${savedLine("x")}\n`);
  await new Promise((r) => setImmediate(r));
  c.stdout.emit("data", "[RIG] after the shot\n");
  c.emit("close", 0);
  const r = await p;
  assert.equal(r.status, "ok");
  assert.match(r.stdout, /\[RIG\] after the shot/);
  assert.equal(kills, 0, "a child that exits on its own is never killed");
});

test("a child that hangs after the marker is killed at the drain grace, still ok (#5)", async () => {
  const c = fakeChild();
  let killed = false;
  c.kill = () => {
    killed = true;
    return true;
  };
  const r = await runCapture({
    godotBin: "g",
    projectDir: "/p",
    scene: "s",
    label: "x",
    timeoutMs: 60000,
    drainGraceMs: 20,
    spawnFn: () => {
      setImmediate(() => c.stdout.emit("data", `${savedLine("x")}\n`));
      return c;
    },
  });
  assert.equal(r.status, "ok");
  assert.ok(killed, "the hung child is killed (killTree) once the grace runs out");
});
