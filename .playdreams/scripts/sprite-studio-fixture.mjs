#!/usr/bin/env node
// Deterministic fixtures for the picker's tests and browser scenarios: synthetic frames, and a
// scratch harness project (git-initialized so the store's ignore check is real, with a Godot game
// directory) holding one imported take. Never used by the studio at runtime.
//
//   node .playdreams/scripts/sprite-studio-fixture.mjs --serve [--dir <abs>]
import "./lib/script-run.mjs";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ffmpegPreflight } from "./jen-frames-ffmpeg.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { encodePng } from "./png-codec.mjs";
import { importClip } from "./sprite-studio-import.mjs";
import { IGNORE_RULE, storeRoot } from "./sprite-studio-paths.mjs";
import { initStore } from "./sprite-studio-store-core.mjs";

export const FIXTURE_NOW = () => "2026-09-14T10:00:00.000Z";
const BODY = [40, 160, 60, 255];

/** A 32-unit figure on `ground`: a body stepping right one unit a frame, legs that alternate. */
export function framePng(i, size = 32, { ground = [0, 0, 0, 0] } = {}) {
  const u = size / 32;
  const s = i % 12;
  const data = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const bx = Math.floor(x / u);
      const by = Math.floor(y / u);
      const body = bx >= 6 + s && bx < 14 + s && by >= 8 && by < 22;
      const legs = i % 2 === 0 ? [7 + s, 12 + s] : [9 + s, 10 + s];
      const leg = by >= 22 && by < 28 && legs.includes(bx);
      data.set(body || leg ? BODY : ground, (y * size + x) * 4);
    }
  return encodePng({ width: size, height: size, data });
}

export function writeFrameFolder(dir, count, { size = 32, ground } = {}) {
  mkdirSync(dir, { recursive: true });
  for (let i = 1; i <= count; i++)
    writeFileSync(join(dir, `f_${String(i).padStart(3, "0")}.png`), framePng(i, size, { ground }));
  return dir;
}

/**
 * A green block crossing a magenta ground. Default: a 1 s 96x96 clip at 12 fps.
 * `dur`/`size`/`fps` scale it up for scenarios that need a longer, heavier clip
 * (more frames, bigger frames) so an in-flight clean pass is observable.
 */
export function makeClip(
  path,
  { preflight = ffmpegPreflight(), dur = 1, size = 96, fps = 12 } = {},
) {
  if (!preflight.ok) throw new Error(`${preflight.reason}. ${preflight.hint}`);
  mkdirSync(dirname(path), { recursive: true });
  const r = spawnSync(
    preflight.bin,
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      // The block is an overlaid colour source moved per frame by `t` (seconds), clamped inside
      // the frame. It used to be drawbox with x='10+t*50', but in drawbox `t` is the THICKNESS
      // (here `fill`), evaluated once at setup: older ffmpeg clipped the out-of-frame box silently,
      // ffmpeg 9.1 refuses it ("Position, size or thickness out of range").
      `color=c=0xFF00FF:s=${size}x${size}:d=${dur}:r=${fps}[bg];` +
        `color=c=0x2E7D32:s=24x56:r=${fps}[fg];` +
        "[bg][fg]overlay=x='min(10+t*50,W-w)':y=20:shortest=1",
      "-pix_fmt",
      "yuv420p",
      path,
    ],
    { encoding: "utf8", windowsHide: true },
  );
  if (r.status !== 0)
    throw new Error(
      `ffmpeg could not make the fixture clip: ${String(r.stderr).split("\n").slice(-3).join(" ")}`,
    );
  return path;
}

export function makeScratchRepo(dir, { count = 16, size = 96, now = FIXTURE_NOW } = {}) {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  mkdirSync(join(dir, "game"), { recursive: true });
  mkdirSync(join(dir, ".playdreams"), { recursive: true });
  const git = spawnSync("git", ["init", "-q", dir], { encoding: "utf8", windowsHide: true });
  if (git.status !== 0) throw new Error(`git init failed: ${git.stderr || git.error?.message}`);
  writeFileSync(join(dir, ".gitignore"), `${IGNORE_RULE}\n`);
  writeFileSync(
    join(dir, ".playdreams", "config.json"),
    `${JSON.stringify({ gameDir: "game" })}\n`,
  );
  writeFileSync(
    join(dir, "game", "project.godot"),
    'config_version=5\n\n[application]\nconfig/name="sprite-studio-scratch"\n',
  );
  const root = storeRoot(dir);
  mkdirSync(root, { recursive: true });
  // The store's ignore check is REAL here (that is the point of git-initializing this repo); its
  // git cwd must be this scratch repo, not the process cwd — assertStoreIgnored takes it as `cwd`.
  initStore(root, { cwd: dir });
  const frames = writeFrameFolder(join(dir, "fixture-frames"), count, { size });
  importClip(root, { characterId: "hero", actionId: "walk", frames, options: { fps: 24 }, now });
  return { repo: dir, root };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--dir");
  const dir = at >= 0 ? resolve(argv[at + 1]) : join(tmpdir(), "sprite-studio-demo");
  const { repo } = makeScratchRepo(dir);
  console.log(`[V] scratch harness project: ${repo}`);
  if (argv.includes("--serve")) {
    const { startStudio } = await import("./sprite-studio-capture.mjs");
    const { url } = await startStudio(repo);
    console.log(`[V] open ${url("/art-studio")}`);
  }
}
