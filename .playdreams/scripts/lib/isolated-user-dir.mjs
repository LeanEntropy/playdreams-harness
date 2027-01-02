// Per-run isolated `user://` for the Godot runtime gates (idx37, I099, I172).
//
// Godot resolves `user://` under one machine-global per-app path keyed by project name, so
// concurrent gate runs share ONE save file with each other and with the real profile. Redirecting
// the user-data root for the Godot CHILD gives each run a private save dir, without touching the
// project. Shared by run-smoke and run-capture (and the import child they spawn).
//
// NARROWED: only the ONE variable that holds Godot's user-data root is overridden; every other
// variable passes through unchanged. Windows APPDATA, Linux (and other XDG POSIX) XDG_DATA_HOME,
// macOS HOME — Godot offers no narrower root there, so a macOS run is marked `broad: true`.
//
// Smoke, GUT and capture default to isolated. Use --shared-user, PLAYDREAMS_ISOLATE_USER=0
// or runners.isolateUser: false to share the developer's saves.
import { readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { makeProjectTempDir } from "./project-tmp.mjs";

const ROOT_VAR = { win32: "APPDATA", darwin: "HOME" };

// Pure: the env variable that holds Godot's user-data root on `platform`.
export function userRootVar(platform = process.platform) {
  return ROOT_VAR[platform] ?? "XDG_DATA_HOME";
}

// Pure: the child env with ONLY the user-data root redirected under `dir`. Windows env names are
// case-insensitive, so every case variant of the key (an inherited `AppData`) is dropped first —
// otherwise the child could resolve the real root. POSIX names are case-sensitive: left alone.
export function isolatedUserEnv(baseEnv, dir, platform = process.platform) {
  const key = userRootVar(platform);
  const env = { ...baseEnv };
  if (platform === "win32")
    for (const k of Object.keys(env)) if (k.toUpperCase() === key) delete env[k];
  env[key] = dir;
  return env;
}

// Pure: where Godot puts app_userdata/<project> under the redirected root.
export function userDataRoot(dir, platform = process.platform) {
  if (platform === "win32") return path.join(dir, "Godot", "app_userdata");
  if (platform === "darwin")
    return path.join(dir, "Library", "Application Support", "Godot", "app_userdata");
  return path.join(dir, "godot", "app_userdata");
}

// Engine-written subdirs of user:// that are not game saves.
const ENGINE_OWNED = new Set(["logs", "shader_cache", "vulkan", "d3d12", "metal"]);

function walk(dir, rel, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walk(path.join(dir, e.name), r, out);
    else out.push(r);
  }
}

// Game-written files (as "<project>/<path>") under the isolated root, engine logs/caches excluded.
export function savedUserFiles(dir, platform = process.platform) {
  const base = userDataRoot(dir, platform);
  const out = [];
  let projects;
  try {
    projects = readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch {
    return out;
  }
  for (const p of projects) {
    let entries;
    try {
      entries = readdirSync(path.join(base, p.name), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isDirectory() && ENGINE_OWNED.has(e.name)) continue;
      if (e.isDirectory()) walk(path.join(base, p.name, e.name), `${p.name}/${e.name}`, out);
      else out.push(`${p.name}/${e.name}`);
    }
  }
  return out.sort();
}

// Create a fresh temp user-data root and the child env that redirects Godot into it.
// Returns { dir, env, info, platform }; the caller removes `dir` when the run resolves.
export function createIsolatedUserDir(platform = process.platform) {
  const dir = makeProjectTempDir("pd-godot-user-");
  const info = {
    enabled: true,
    os: platform,
    variable: userRootVar(platform),
    broad: platform === "darwin",
  };
  return { dir, env: isolatedUserEnv(process.env, dir, platform), info, platform };
}

// Isolation gate — the flag, PLAYDREAMS_ISOLATE_USER=1/true, or config `runners.isolateUser:
// true` turns it on; `--shared-user`, PLAYDREAMS_ISOLATE_USER=0/false or `isolateUser: false` turns
// it off. Otherwise the caller's defaultOn applies.
export function isolationOptIn(
  argv = [],
  env = process.env,
  config = null,
  { defaultOn = false } = {},
) {
  if (Array.isArray(argv) && argv.includes("--isolate-user")) return true;
  if (Array.isArray(argv) && argv.includes("--shared-user")) return false;
  const v = env?.PLAYDREAMS_ISOLATE_USER;
  if (v === "1" || v === "true") return true;
  if (v === "0" || v === "false") return false;
  const c = config?.runners?.isolateUser;
  return c === true || c === false ? c : defaultOn;
}

// Only parsed runner flags count. A value forwarded via --game-arg or --user-arg
// must never opt the runner into sharing the developer's saves.
export function captureUserDirFn(flags, env, config) {
  const argv = ["isolate-user", "shared-user"].filter((k) => flags[k]).map((k) => `--${k}`);
  return isolationOptIn(argv, env, config, { defaultOn: true }) ? createIsolatedUserDir : null;
}

// Wire per-run isolation into a runner. `userDirFn` (default null) makes the private root; when
// set, every child spawned through `spawnFn` (the import warmup included) inherits the isolated
// env, and `finalize(promise)` stamps `result.isolation` and then removes the temp dir
// (best-effort). With no factory this is a pass-through.
// `userFilesWritten` / `savedFiles` only OBSERVE that the game wrote files under the private root;
// that is not a save+readback, so `savePersistedWithinRun` stays null (unmeasured) here — only
// run-save-probe.mjs (lib/save-probe.mjs) measures it, and overwrites the field.
export function withIsolatedUser(userDirFn, spawnFnRaw) {
  const isolate = userDirFn ? userDirFn() : null;
  const spawnFn = isolate ? (bin, args) => spawnFnRaw(bin, args, { env: isolate.env }) : spawnFnRaw;
  const probe = (r) => {
    if (r && typeof r === "object") {
      const platform = isolate.platform ?? process.platform;
      const savedFiles = savedUserFiles(isolate.dir, platform);
      r.isolation = {
        ...(isolate.info ?? { enabled: true, os: platform, variable: userRootVar(platform) }),
        savePersistedWithinRun: null,
        userFilesWritten: savedFiles.length > 0,
        savedFiles,
      };
    }
    return r;
  };
  const finalize = (promise) =>
    isolate
      ? promise.then(probe).finally(() => {
          try {
            rmSync(isolate.dir, { recursive: true, force: true });
          } catch {
            /* leave the temp dir for the OS to reap */
          }
        })
      : promise;
  return { spawnFn, finalize, dir: isolate?.dir ?? null };
}
