// jen-frames-ffmpeg — ffmpeg discovery, preflight and frame extraction.
//
// ffmpeg is the ONE unavoidable external dependency of the video-to-frames
// pipeline: there is no reasonable zero-dep video decoder, and every other stage
// (matte, downscale, palette, registration, playback) is pure JS in this repo.
// So it is never assumed present — it is discovered, preflighted, and reported
// with an actionable per-OS install hint.
//
// Cross-platform by construction: candidates are probed with execFileSync and an
// ARGUMENT ARRAY (never a shell string), so a path containing spaces — the
// normal case on Windows (`C:\Program Files\...`) — is passed verbatim.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join, win32 } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";

// Well-known install locations, checked AFTER the PATH lookup and the
// FFMPEG_BIN override. Windows first-class: winget shims, Chocolatey, Scoop,
// and the common manual `C:\ffmpeg\bin` unzip.
export function candidatePaths(platform = process.platform, env = process.env) {
  const out = [];
  if (env.FFMPEG_BIN) out.push(env.FFMPEG_BIN);
  out.push(platform === "win32" ? "ffmpeg.exe" : "ffmpeg"); // resolved via PATH
  if (platform === "win32") {
    const pf = env.ProgramFiles || "C:\\Program Files";
    const pd = env.ProgramData || "C:\\ProgramData";
    const la = env.LOCALAPPDATA || "";
    const up = env.USERPROFILE || "";
    out.push(win32.join(pf, "ffmpeg", "bin", "ffmpeg.exe"));
    out.push("C:\\ffmpeg\\bin\\ffmpeg.exe");
    out.push(win32.join(pd, "chocolatey", "bin", "ffmpeg.exe"));
    if (la) out.push(win32.join(la, "Microsoft", "WinGet", "Links", "ffmpeg.exe"));
    if (up) out.push(win32.join(up, "scoop", "shims", "ffmpeg.exe"));
  } else {
    out.push(
      "/opt/homebrew/bin/ffmpeg",
      "/usr/local/bin/ffmpeg",
      "/usr/bin/ffmpeg",
      "/snap/bin/ffmpeg",
    );
  }
  return out;
}

// What to tell the user when it is missing. Per-OS and copy-pasteable.
export function installHint(platform = process.platform) {
  if (platform === "win32")
    return "install ffmpeg: `winget install --id Gyan.FFmpeg -e` (or `choco install ffmpeg`), then reopen the shell so PATH refreshes — or set FFMPEG_BIN to the full ffmpeg.exe path";
  if (platform === "darwin") return "install ffmpeg: `brew install ffmpeg` — or set FFMPEG_BIN";
  return "install ffmpeg: `sudo apt install ffmpeg` (Debian/Ubuntu) or `sudo dnf install ffmpeg` — or set FFMPEG_BIN";
}

// Probe one candidate. Returns its version banner line, or null if it isn't a
// runnable ffmpeg. Absolute candidates that don't exist are skipped without
// spawning; bare names are left to the OS PATH resolver.
export function probe(bin, { run = defaultRun } = {}) {
  const looksAbsolute = /[\\/]/.test(bin);
  if (looksAbsolute && !existsSync(bin)) return null;
  try {
    const out = run(bin, ["-version"]);
    const first = String(out).split(/\r?\n/)[0].trim();
    return /ffmpeg version/i.test(first) ? first : null;
  } catch {
    return null;
  }
}

function defaultRun(bin, args) {
  return execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

// The preflight. NEVER throws — callers decide whether a missing ffmpeg is
// fatal, and the skill reports the hint to the user rather than failing opaquely.
//   { ok: true,  bin, version }
//   { ok: false, reason, hint, tried: [...] }
export function ffmpegPreflight({ platform = process.platform, env = process.env, run } = {}) {
  const tried = candidatePaths(platform, env);
  for (const bin of tried) {
    const version = probe(bin, { run });
    if (version) return { ok: true, bin, version };
  }
  return {
    ok: false,
    reason: "ffmpeg not found on PATH or in any known install location",
    hint: installHint(platform),
    tried,
  };
}

// Game animation runs at 8-18 fps, not 24/30. Higher just costs memory and reads
// uncannily smooth. These are the defaults the skill offers per content type.
export const FPS_BY_CONTENT = { ambient: 8, walk: 12, attack: 15, death: 18 };

// Build the ffmpeg argv. Kept pure so a test can assert the command without
// spawning anything. `f_%03d.png` matches the load-until-missing convention both
// playback layers use; ffmpeg numbers from 1, which is what they expect.
export function extractArgs({ video, fps, outDir, pattern = "f_%03d.png" }) {
  return ["-y", "-i", video, "-vf", `fps=${fps}`, join(outDir, pattern)];
}

// Extract frames from `video` at `fps` into `outDir`. Returns the sorted list of
// written PNG paths. Throws with the install hint if ffmpeg is unavailable.
export function extractFrames({
  video,
  fps,
  outDir,
  preflight = ffmpegPreflight(),
  run = defaultRun,
}) {
  if (!preflight.ok) throw new Error(`${preflight.reason}. ${preflight.hint}`);
  if (!existsSync(video)) throw new Error(`video not found: ${video}`);
  mkdirSync(outDir, { recursive: true });
  run(preflight.bin, extractArgs({ video, fps, outDir }));
  return listFrames(outDir);
}

// Frames from a TIME WINDOW of a clip, downscaled. The per-span decode path the
// footage analysers need: they measure ONE span at a time, so decoding the whole
// clip to reach 9-23.8s is wasted work and wasted memory.
// `-ss`/`-t` go BEFORE `-i` so ffmpeg SEEKS instead of decoding and discarding the
// head of the clip; `scale=W:-2` preserves the aspect and lands on an even height
// (odd heights are rejected by yuv420 encoders and by half the scaler paths).
export function windowExtractArgs({
  video,
  startS,
  durationS,
  fps,
  width,
  outDir,
  pattern = "w_%05d.png",
}) {
  const chain = width ? `fps=${fps},scale=${width}:-2` : `fps=${fps}`;
  return [
    "-y",
    "-hide_banner",
    "-ss",
    String(startS),
    "-t",
    String(durationS),
    "-i",
    video,
    "-vf",
    chain,
    "-an",
    join(outDir, pattern),
  ];
}

// Run windowExtractArgs into a FRESH directory and return the written paths.
// The directory is emptied first: a stale frame left by an earlier span would be
// silently swept up by listFrames and measured as part of this one.
export function extractWindowFrames({
  video,
  startS,
  durationS,
  fps,
  width,
  outDir,
  preflight = ffmpegPreflight(),
  run = defaultRun,
}) {
  if (!preflight.ok) throw new Error(`${preflight.reason}. ${preflight.hint}`);
  if (!existsSync(video)) throw new Error(`video not found: ${video}`);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  run(preflight.bin, windowExtractArgs({ video, startS, durationS, fps, width, outDir }));
  return listFrames(outDir);
}

// Frame files in a directory, filename-sorted with a NUMERIC tiebreak so
// f_2.png never sorts after f_10.png. Both the picker and the cleaner use this,
// so the indices a human sees always line up with the frames that get trimmed.
export function listFrames(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.toLowerCase().endsWith(".png"))
    .sort((a, b) => {
      const na = Number((a.match(/(\d+)/g) || []).at(-1));
      const nb = Number((b.match(/(\d+)/g) || []).at(-1));
      if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
      return a.localeCompare(b);
    })
    .map((n) => join(dir, n));
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  loadEnvOrExit(process.cwd());
  const r = ffmpegPreflight();
  if (r.ok) console.log(`[V] ffmpeg: ${r.bin}\n    ${r.version}`);
  else {
    console.error(`[X] ${r.reason}\n    ${r.hint}\n    tried:\n      ${r.tried.join("\n      ")}`);
    process.exit(1);
  }
}
