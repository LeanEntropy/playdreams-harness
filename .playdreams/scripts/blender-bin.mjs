#!/usr/bin/env node
// blender-bin — Blender discovery, preflight and install hint. Blender is OPTIONAL: only the
// blender-assets skill needs it, so it is discovered, never assumed, and a box without it gets an
// actionable hint (the ffmpeg posture of jen-frames-ffmpeg.mjs). Order: BLENDER_BIN (project .env
// or OS env) -> PATH -> per-OS install locations, newest version first. Minimum Blender 4.2 LTS.
//   node .playdreams/scripts/blender-bin.mjs      (prints the preflight verdict)
import "./lib/script-run.mjs";
import { existsSync, readdirSync } from "node:fs";
import { win32 } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

export const MIN_VERSION = [4, 2];

const versionOf = (name) => (String(name).match(/(\d+)\.(\d+)/) ?? [0, 0, 0]).slice(1).map(Number);
const newestFirst = (a, b) => {
  const [am, an] = versionOf(a);
  const [bm, bn] = versionOf(b);
  return bm - am || bn - an;
};

function listDir(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

export function candidatePaths(platform = process.platform, env = process.env, list = listDir) {
  const out = [];
  if (env.BLENDER_BIN) out.push(env.BLENDER_BIN);
  out.push(platform === "win32" ? "blender.exe" : "blender");
  if (platform === "win32") {
    const bases = [
      env.ProgramFiles || "C:\\Program Files",
      env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
    ];
    for (const base of bases) {
      const root = win32.join(base, "Blender Foundation");
      const installs = list(root)
        .filter((n) => /^Blender\b/i.test(n))
        .sort(newestFirst);
      for (const d of installs) out.push(win32.join(root, d, "blender.exe"));
      out.push(win32.join(base, "Steam", "steamapps", "common", "Blender", "blender.exe"));
    }
  } else if (platform === "darwin") out.push("/Applications/Blender.app/Contents/MacOS/Blender");
  else out.push("/usr/bin/blender", "/usr/local/bin/blender", "/snap/bin/blender");
  return out;
}

export function parseVersion(text) {
  const m = String(text).match(/Blender\s+(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3] ?? 0), text: m[0] };
}

const defaultRun = (bin, args) =>
  execFileSync(bin, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 60000,
    windowsHide: true,
  });

export function probe(bin, { run = defaultRun, exists = existsSync } = {}) {
  if (/[\\/]/.test(bin) && !exists(bin)) return null;
  try {
    return parseVersion(run(bin, ["-b", "--factory-startup", "--version"]));
  } catch {
    return null;
  }
}

export function installHint(platform = process.platform) {
  if (platform === "win32")
    return "install Blender 4.2 LTS or newer: `winget install --id BlenderFoundation.Blender -e`, or set BLENDER_BIN in the project .env";
  if (platform === "darwin")
    return "install Blender 4.2 LTS or newer: `brew install --cask blender`, or set BLENDER_BIN";
  return "install Blender 4.2 LTS or newer (blender.org, or `sudo snap install blender --classic`), or set BLENDER_BIN";
}

const newEnough = (v) =>
  v.major > MIN_VERSION[0] || (v.major === MIN_VERSION[0] && v.minor >= MIN_VERSION[1]);

export function blenderPreflight({
  platform = process.platform,
  env = process.env,
  run,
  exists,
  list,
} = {}) {
  const tried = candidatePaths(platform, env, list);
  const tooOld = [];
  for (const bin of tried) {
    const v = probe(bin, { run, exists });
    if (!v) continue;
    if (newEnough(v)) return { ok: true, bin, version: v };
    tooOld.push(`${bin} (${v.text})`);
  }
  const reason = tooOld.length
    ? `only Blender older than ${MIN_VERSION.join(".")} found: ${tooOld.join(", ")}`
    : "Blender not found (BLENDER_BIN, PATH, or any known install location)";
  return { ok: false, reason, hint: installHint(platform), tried };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  loadEnvOrExit(".");
  const p = blenderPreflight();
  const v = p.ok
    ? verdict({
        status: "pass",
        checked: 1,
        of: 1,
        unit: "blender(s)",
        detail: `${p.bin} (${p.version.text})`,
      })
    : unverifiable(`${p.reason}. ${p.hint}`, { unit: "blender(s)" });
  process.exit(report("blender-bin", v));
}
