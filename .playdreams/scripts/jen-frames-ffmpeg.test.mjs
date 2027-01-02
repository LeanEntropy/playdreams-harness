import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  candidatePaths,
  extractArgs,
  extractWindowFrames,
  ffmpegPreflight,
  installHint,
  listFrames,
  windowExtractArgs,
} from "./jen-frames-ffmpeg.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

test("candidatePaths puts FFMPEG_BIN first, then PATH, then per-OS install locations", () => {
  const win = candidatePaths("win32", {
    FFMPEG_BIN: "D:\\tools\\ffmpeg.exe",
    ProgramFiles: "C:\\Program Files",
    ProgramData: "C:\\ProgramData",
    LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local",
    USERPROFILE: "C:\\Users\\u",
  });
  assert.equal(win[0], "D:\\tools\\ffmpeg.exe");
  assert.equal(win[1], "ffmpeg.exe", "PATH lookup uses the .exe name on Windows");
  assert.ok(
    win.some((p) => p.includes("WinGet")),
    "winget shim covered",
  );
  assert.ok(
    win.some((p) => p.includes("chocolatey")),
    "chocolatey covered",
  );
  assert.ok(
    win.some((p) => p.includes("scoop")),
    "scoop covered",
  );
  assert.ok(
    win.some((p) => p.startsWith("C:\\Program Files\\")),
    "a Program Files path with a SPACE is carried verbatim, never quoted/split",
  );

  const nix = candidatePaths("linux", {});
  assert.equal(nix[0], "ffmpeg");
  assert.ok(nix.includes("/usr/bin/ffmpeg"));
  assert.ok(candidatePaths("darwin", {}).includes("/opt/homebrew/bin/ffmpeg"));
});

test("installHint is actionable and per-OS", () => {
  assert.match(installHint("win32"), /winget install|choco install/);
  assert.match(installHint("darwin"), /brew install/);
  assert.match(installHint("linux"), /apt install|dnf install/);
  for (const p of ["win32", "darwin", "linux"]) assert.match(installHint(p), /FFMPEG_BIN/);
});

test("preflight reports ok with the binary it found", () => {
  const dir = makeTempDir("pd-ffm-");
  const bin = join(dir, "ffmpeg.exe"); // a path WITH a separator, as a real override is
  writeFileSync(bin, "x");
  const r = ffmpegPreflight({
    platform: "win32",
    env: { FFMPEG_BIN: bin },
    run: () => "ffmpeg version 7.1 Copyright (c) 2000-2024\nbuilt with gcc",
  });
  assert.equal(r.ok, true);
  assert.equal(r.bin, bin);
  assert.match(r.version, /^ffmpeg version 7\.1/);
});

test("an absolute FFMPEG_BIN that does not exist is skipped, never spawned", () => {
  let spawned = 0;
  const r = ffmpegPreflight({
    platform: "linux",
    env: { FFMPEG_BIN: "/definitely/not/here/ffmpeg" },
    run: (bin) => {
      spawned += 1;
      if (bin === "ffmpeg") return "ffmpeg version 7.1";
      throw new Error("ENOENT");
    },
  });
  assert.equal(r.ok, true);
  assert.equal(r.bin, "ffmpeg", "falls through to the PATH lookup");
  assert.equal(spawned, 1, "the missing override was never executed");
});

test("preflight FAILS CLOSED with a hint and the list it tried when nothing runs", () => {
  const r = ffmpegPreflight({
    platform: "win32",
    env: {},
    run: () => {
      throw new Error("ENOENT");
    },
  });
  assert.equal(r.ok, false);
  assert.match(r.reason, /not found/);
  assert.match(r.hint, /winget/);
  assert.ok(r.tried.length > 3);
});

test("preflight rejects a binary that runs but is not ffmpeg", () => {
  const r = ffmpegPreflight({ platform: "linux", env: {}, run: () => "GNU bash, version 5.2" });
  assert.equal(r.ok, false);
});

test("extractArgs builds an ARGUMENT ARRAY — a path with spaces needs no quoting", () => {
  const args = extractArgs({
    video: "C:\\Users\\me\\My Videos\\boss clip.mp4",
    fps: 15,
    outDir: "C:\\out dir",
  });
  assert.deepEqual(args.slice(0, 5), [
    "-y",
    "-i",
    "C:\\Users\\me\\My Videos\\boss clip.mp4",
    "-vf",
    "fps=15",
  ]);
  assert.match(args[5], /f_%03d\.png$/);
  assert.ok(
    args.every((a) => !a.includes('"')),
    "never pre-quoted — execFileSync passes them verbatim",
  );
});

test("windowExtractArgs SEEKS: -ss/-t come BEFORE -i, never after", () => {
  const args = windowExtractArgs({
    video: "C:\\Users\\me\\My Videos\\boss clip.mp4",
    startS: 9,
    durationS: 14.8,
    fps: 6,
    width: 360,
    outDir: "C:\\out dir",
  });
  const ss = args.indexOf("-ss");
  const t = args.indexOf("-t");
  const i = args.indexOf("-i");
  assert.ok(ss !== -1 && t !== -1 && i !== -1);
  assert.ok(
    ss < i && t < i,
    "after -i ffmpeg DECODES and discards the head of the clip instead of seeking",
  );
  assert.equal(args[ss + 1], "9");
  assert.equal(args[t + 1], "14.8");
  assert.equal(args[i + 1], "C:\\Users\\me\\My Videos\\boss clip.mp4");
  assert.equal(args.at(-1), join("C:\\out dir", "w_%05d.png"));
  assert.ok(
    args.every((a) => !a.includes('"')),
    "never pre-quoted — execFileSync passes them verbatim",
  );
});

test("windowExtractArgs scales to an EVEN height, and omits scale when no width is given", () => {
  const scaled = windowExtractArgs({
    video: "v.mp4",
    startS: 0,
    durationS: 1,
    fps: 6,
    width: 360,
    outDir: "out",
  });
  assert.equal(
    scaled[scaled.indexOf("-vf") + 1],
    "fps=6,scale=360:-2",
    "-2 keeps the aspect and lands on an even height; odd heights are rejected by yuv420 and half the scaler paths",
  );
  const native = windowExtractArgs({
    video: "v.mp4",
    startS: 0,
    durationS: 1,
    fps: 6,
    outDir: "out",
  });
  assert.equal(native[native.indexOf("-vf") + 1], "fps=6");
  assert.match(scaled.at(-1), /w_%05d\.png$/);
});

test("extractWindowFrames EMPTIES the output dir — a stale frame is never swept into the next span", () => {
  const dir = makeTempDir("pd-window-");
  const outDir = join(dir, "span-a");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "w_00001.png"), "stale frame from an earlier span");
  const video = join(dir, "clip.mp4");
  writeFileSync(video, "x");
  let ran = null;
  const paths = extractWindowFrames({
    video,
    startS: 2,
    durationS: 3,
    fps: 6,
    width: 180,
    outDir,
    preflight: { ok: true, bin: "ffmpeg" },
    run: (bin, args) => {
      ran = { bin, args };
      assert.equal(existsSync(join(outDir, "w_00001.png")), false, "cleared BEFORE ffmpeg writes");
      writeFileSync(join(outDir, "w_00001.png"), "fresh");
    },
  });
  assert.equal(ran.bin, "ffmpeg");
  assert.deepEqual(
    paths.map((p) => p.split(/[\\/]/).pop()),
    ["w_00001.png"],
  );
});

test("extractWindowFrames refuses without ffmpeg, and refuses a missing video", () => {
  const dir = makeTempDir("pd-window-");
  assert.throws(
    () =>
      extractWindowFrames({
        video: join(dir, "clip.mp4"),
        startS: 0,
        durationS: 1,
        fps: 6,
        outDir: join(dir, "o"),
        preflight: { ok: false, reason: "ffmpeg not found", hint: "install it" },
        run: () => assert.fail("must not spawn"),
      }),
    /ffmpeg not found/,
  );
  assert.throws(
    () =>
      extractWindowFrames({
        video: join(dir, "gone.mp4"),
        startS: 0,
        durationS: 1,
        fps: 6,
        outDir: join(dir, "o"),
        preflight: { ok: true, bin: "ffmpeg" },
        run: () => assert.fail("must not spawn"),
      }),
    /video not found/,
  );
});

test("listFrames sorts NUMERICALLY, so f_2 never lands after f_10", () => {
  const dir = makeTempDir("pd-frames-");
  for (const n of ["f_10.png", "f_2.png", "f_1.png", "notes.txt"]) writeFileSync(join(dir, n), "x");
  assert.deepEqual(
    listFrames(dir).map((p) => p.split(/[\\/]/).pop()),
    ["f_1.png", "f_2.png", "f_10.png"],
  );
  assert.deepEqual(listFrames(join(dir, "missing")), [], "a missing dir is empty, not a throw");
});
