// Single source of truth for a project's Godot engine version: the BINARY. The version is DERIVED
// from `godot --version` (authoritative), never stored redundantly. Consumers read the shape they
// need (majorMinor for pins, full for the export-templates dir). Fixes the "version pinned in ~8
// disagreeing places" problem: there is one place — the binary — and everything else is a cache.

import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "./lib/env-child.mjs";
import { loadEnvInto, resolveEnv } from "./lib/env-layers.mjs";

// `godot --version` → "4.7.stable.official.<hex>" or "4.6.2.stable.official.<hex>". Also parses a
// binary filename hint ("Godot_v4.7-stable_win64.exe") as the fallback. Returns every shape at once.
export function parseGodotVersion(raw) {
  if (!raw) return null;
  const m = String(raw)
    .trim()
    .match(/v?(\d+)\.(\d+)(?:\.(\d+))?[.\-_](stable|beta\d*|rc\d*|dev\d*)/i);
  if (!m) return null;
  const [, major, minor, patch, statusRaw] = m;
  const status = statusRaw.toLowerCase();
  const majorMinor = `${major}.${minor}`;
  const full = patch ? `${major}.${minor}.${patch}.${status}` : `${major}.${minor}.${status}`;
  return { majorMinor, patch: patch ?? null, status, full };
}

export function resolveActiveBin(env = process.env) {
  return env.GODOT_BIN || env.GODOT_EDITOR_PATH || null;
}

export function runGodotVersion(bin, execFn = execFileSync) {
  if (!bin) return null;
  try {
    return String(
      execFn(bin, ["--version"], {
        encoding: "utf8",
        timeout: 10000,
        stdio: ["ignore", "pipe", "ignore"],
      }),
    ).trim();
  } catch {
    return null;
  }
}

// Binary must exist; `--version` is authoritative; the filename is only a fallback hint (footgun #2:
// a renamed/oddly-versioned binary must not drive the reported version).
export function versionFromBin(bin, { execFn = execFileSync, fsLike = nodeFs } = {}) {
  if (!bin || !fsLike.existsSync(bin)) return null;
  const parsed = parseGodotVersion(runGodotVersion(bin, execFn)) ?? parseGodotVersion(bin);
  return parsed ? { ...parsed, bin } : null;
}

/**
 * What is wrong with the configured Godot program, in plain words, or null when it resolves. It names
 * only GODOT_BIN (or GODOT_EDITOR_PATH) and that one value, never another line of the env files.
 */
export function binProblem({ root = ".", baseEnv = process.env, onlyWhenSet = false, ...io } = {}) {
  const env = loadEnvInto(root, { ...baseEnv }, { warn: () => {} });
  const bin = resolveActiveBin(env);
  const fix =
    'Set it with: node .playdreams/scripts/set-godot-bin.mjs "<path to the Godot program>"';
  if (!bin) return onlyWhenSet ? null : `no Godot program is set (GODOT_BIN in .env). ${fix}`;
  if (versionFromBin(bin, io)) return null;
  const name = env.GODOT_BIN ? "GODOT_BIN" : "GODOT_EDITOR_PATH";
  if (DOUBLED.test(bin))
    return `${name} has its name twice: ${name}=${bin}. Only the path belongs after the first "=". ${fix}`;
  if (!(io.fsLike ?? nodeFs).existsSync(bin))
    return `${name} points at a program that does not exist: ${bin}. ${fix}`;
  return `${name} points at a file that is not a Godot program: ${bin}. ${fix}`;
}
// "GODOT_BIN=GODOT_BIN=C:/..." — the name pasted along with the value.
export const DOUBLED = /^\s*["']?GODOT_(?:BIN|EDITOR_PATH)\s*=\s*/i;

// Overlay .env/.env.local with LOCAL-.env-wins semantics (identical to every run-*.mjs), then
// resolve — a project's own .env GODOT_BIN now overrides a stale global OS var.
export function resolveEngineVersion({
  root = ".",
  baseEnv = process.env,
  execFn = execFileSync,
  fsLike = nodeFs,
} = {}) {
  const env = loadEnvInto(root, { ...baseEnv });
  return versionFromBin(resolveActiveBin(env), { execFn, fsLike });
}

// mtime-keyed cache for the (~1s on Windows) `godot --version` exec. The binary's
// mtime only changes when the user swaps/upgrades Godot, so the parsed version is
// cached under var/state and re-derived only when {bin, mtime} differ. Cache
// read/write failures degrade silently to the uncached path; a missing binary is
// never cached (resolving null is already fast).
export const ENGINE_VERSION_CACHE = ".playdreams/var/state/engine-version-cache.json";

export function resolveEngineVersionCached({
  root = ".",
  baseEnv = process.env,
  execFn = execFileSync,
  fsLike = nodeFs,
} = {}) {
  const env = loadEnvInto(root, { ...baseEnv });
  const bin = resolveActiveBin(env);
  if (!bin || !fsLike.existsSync(bin)) return null;
  let mtime = null;
  try {
    mtime = fsLike.statSync(bin).mtimeMs;
  } catch {
    /* stat failed — fall through uncached */
  }
  const cachePath = join(root, ENGINE_VERSION_CACHE);
  if (mtime != null) {
    try {
      const c = JSON.parse(fsLike.readFileSync(cachePath, "utf8"));
      if (c.bin === bin && c.mtime === mtime && c.version) return c.version;
    } catch {
      /* no/stale cache */
    }
  }
  const v = versionFromBin(bin, { execFn, fsLike });
  if (v && mtime != null) {
    try {
      fsLike.mkdirSync(dirname(cachePath), { recursive: true });
      fsLike.writeFileSync(cachePath, JSON.stringify({ bin, mtime, version: v }, null, 2) + "\n");
    } catch {
      /* cache write is best-effort */
    }
  }
  return v;
}

// Local config wins over a same-named OS var everywhere, so a differing OS GODOT_BIN can no longer
// silently override the file value. This surfaces the disagreement so a user who set both is not
// confused about which value is active. "The file value" is whatever a file layer resolved —
// .env, .env.local, the main checkout's pair or the publisher file — never a hand-parsed line.
export function detectBinDisagreement({ root = ".", baseEnv = process.env, fsLike = nodeFs } = {}) {
  const osBin = baseEnv.GODOT_BIN || null;
  const r = resolveEnv({ root, osEnv: baseEnv, fs: fsLike, warn: () => {} });
  const envBin = r.sources.GODOT_BIN && r.sources.GODOT_BIN !== "os" ? r.env.GODOT_BIN : null;
  return { osBin, envBin, disagree: !!(osBin && envBin && osBin !== envBin) };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const at = process.argv.indexOf("--engine");
  // `--engine <e>`: the installed version of any engine. The detect module imports this file, so it
  // loads with .then(), never a top-level await: an awaited import deadlocks on this entry module.
  if (at !== -1) {
    const engine = process.argv[at + 1];
    const mods = [import("./lib/engine-version-detect.mjs"), import("./lib/engine-version.mjs")];
    Promise.all(mods).then(([{ versionForGate }, { isKnownEngine }]) => {
      if (!isKnownEngine(engine)) {
        console.error(`[engine-version] unknown engine "${engine}" — known: godot, unity, web`);
        process.exit(2);
      }
      const r = versionForGate({ root: process.cwd(), engine }); // the gate's own precedence
      if (r.error) {
        console.error(r.error); // a refused stored version is a usage error, like an unknown engine
        process.exit(2);
      }
      console.log(
        r.version ? `[engine-version] ${engine}: ${r.version} (from ${r.source})` : r.line,
      );
      process.exit(0);
    });
  } else printActive();
}

function printActive() {
  const v = resolveEngineVersion({ root: process.cwd() });
  console.log(
    v
      ? `[engine-version] active: ${v.majorMinor} (templates dir: ${v.full}) — ${v.bin}`
      : `[engine-version] ${binProblem({ root: process.cwd() })}`,
  );
  process.exit(0);
}
